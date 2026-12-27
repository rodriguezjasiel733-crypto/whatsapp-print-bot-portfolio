import sys, os, json, io, base64, zipfile, re, shutil, subprocess, tempfile, glob, time
from PIL import Image, ImageOps, ImageEnhance, ImageFilter

def aplicar_filtro_escaner(im):
    gris = im.convert("L")
    gris = ImageOps.autocontrast(gris, cutoff=1.5)
    tabla = [255 if i > 198 else int((i / 198.0) * 215) for i in range(256)]
    limpia = gris.point(tabla)
    res = ImageEnhance.Contrast(limpia.convert("RGB")).enhance(1.38)
    return res.filter(ImageFilter.UnsharpMask(radius=1.3, percent=150, threshold=2))

def detectar_si_parece_documento_o_tramite(im):
    try:
        small = im.resize((120, 120)).convert("L")
        hist = small.histogram()
        total = float(sum(hist)) or 1.0
        claros = sum(hist[200:]) / total
        oscuros = sum(hist[:75]) / total
        return claros > 0.38 and oscuros > 0.015
    except Exception as exc_mq:
        sys.stderr.write(f"[maquetar_pdf_cm] ERROR: {exc_mq}\n")
        return False

def mejorar_nitidez_impresion(im, factor_escala=1.0, es_credencial=False, forzar_hd=False):
    es_doc = forzar_hd or es_credencial or detectar_si_parece_documento_o_tramite(im)
    if es_credencial or es_doc or factor_escala > 1.05:
        im = ImageOps.autocontrast(im, cutoff=0.35 if es_doc else 0.5)
        im = ImageEnhance.Contrast(im).enhance(1.10 if (es_credencial or es_doc) else 1.05)
        if factor_escala > 1.35 or es_credencial or es_doc:
            im = im.filter(ImageFilter.UnsharpMask(radius=1.5, percent=175, threshold=2))
            im = ImageEnhance.Sharpness(im).enhance(1.30)
        else:
            im = im.filter(ImageFilter.UnsharpMask(radius=1.1, percent=135, threshold=2))
    return im

def redimensionar_con_super_nitidez(im, target_w, target_h, resample_mode, es_credencial=False, forzar_hd=False, modo_rapido=False):
    w0, h0 = max(1, im.width), max(1, im.height)
    factor = max(target_w / float(w0), target_h / float(h0))
    if modo_rapido and not es_credencial:
        im_out = im.resize((target_w, target_h), resample_mode)
        return im_out.filter(ImageFilter.UnsharpMask(radius=1.1, percent=125, threshold=2))
    # Si la imagen original es pequena (ej. captura o WhatsApp comprimido) y sube > 1.6x, escalar en 2 pasos con enfoque intermedio
    if factor > 1.65:
        mid_w, mid_h = max(1, int(w0 * (factor ** 0.5))), max(1, int(h0 * (factor ** 0.5)))
        im_mid = im.resize((mid_w, mid_h), resample_mode)
        im_mid = im_mid.filter(ImageFilter.UnsharpMask(radius=1.1, percent=120, threshold=2))
        im_out = im_mid.resize((target_w, target_h), resample_mode)
    else:
        im_out = im.resize((target_w, target_h), resample_mode)
    return mejorar_nitidez_impresion(im_out, factor_escala=factor, es_credencial=es_credencial, forzar_hd=forzar_hd)

def recortar_margen_blanco_imagen(im, max_recorte_pct=0.26):
    W_orig, H_orig = im.size
    if W_orig < 80 or H_orig < 80:
        return im
    escala = 360.0 / max(W_orig, H_orig)
    w, h = max(40, int(W_orig * escala)), max(40, int(H_orig * escala))
    bilinear = getattr(Image, "Resampling", Image).BILINEAR
    small = im.resize((w, h), bilinear).convert("RGB")
    px = small.load()
    def es_blanco(p):
        return p[0] >= 242 and p[1] >= 242 and p[2] >= 242
    top, bottom, left, right = 0, h - 1, 0, w - 1
    lim_h, lim_w = int(h * max_recorte_pct), int(w * max_recorte_pct)
    while top < lim_h:
        no_blancos = sum(1 for x in range(w) if not es_blanco(px[x, top]))
        if no_blancos > max(1, int(w * 0.015)): break
        top += 1
    while bottom > h - 1 - lim_h and bottom > top + 20:
        no_blancos = sum(1 for x in range(w) if not es_blanco(px[x, bottom]))
        if no_blancos > max(1, int(w * 0.015)): break
        bottom -= 1
    while left < lim_w:
        no_blancos = sum(1 for y in range(top, bottom + 1) if not es_blanco(px[left, y]))
        if no_blancos > max(1, int((bottom - top + 1) * 0.015)): break
        left += 1
    while right > w - 1 - lim_w and right > left + 20:
        no_blancos = sum(1 for y in range(top, bottom + 1) if not es_blanco(px[right, y]))
        if no_blancos > max(1, int((bottom - top + 1) * 0.015)): break
        right -= 1
    if top == 0 and left == 0 and bottom == h - 1 and right == w - 1:
        return im
    inset_x = max(1, int(W_orig / float(w))) if (left > 0 or right < w - 1) else 0
    inset_y = max(1, int(H_orig / float(h))) if (top > 0 or bottom < h - 1) else 0
    x1 = max(0, int((left / float(w)) * W_orig) + (inset_x if left > 0 else 0))
    y1 = max(0, int((top / float(h)) * H_orig) + (inset_y if top > 0 else 0))
    x2 = min(W_orig, int(((right + 1) / float(w)) * W_orig) - (inset_x if right < w - 1 else 0))
    y2 = min(H_orig, int(((bottom + 1) / float(h)) * H_orig) - (inset_y if bottom < h - 1 else 0))
    if x2 - x1 > W_orig * 0.40 and y2 - y1 > H_orig * 0.40:
        return im.crop((x1, y1, x2, y2))
    return im

def detectar_y_recortar_fondo_pil(im, tenia_caja_ia=False):
    W_orig, H_orig = im.size
    if W_orig < 80 or H_orig < 80:
        return im
    escala = 240.0 / max(W_orig, H_orig)
    w, h = max(40, int(W_orig * escala)), max(40, int(H_orig * escala))
    bilinear = getattr(Image, "Resampling", Image).BILINEAR
    small = im.resize((w, h), bilinear).convert("RGB")
    px = small.load()

    muestras_borde = []
    for x in range(w):
        muestras_borde.append(px[x, 0])
        muestras_borde.append(px[x, h - 1])
    for y in range(h):
        muestras_borde.append(px[0, y])
        muestras_borde.append(px[w - 1, y])

    muestras_borde.sort(key=lambda p: p[0] + p[1] + p[2])
    mid = muestras_borde[len(muestras_borde) // 2]
    bg_r, bg_g, bg_b = float(mid[0]), float(mid[1]), float(mid[2])

    c_r, c_g, c_b, cnt = 0, 0, 0, 0
    for y in range(int(h * 0.25), int(h * 0.75)):
        for x in range(int(w * 0.25), int(w * 0.75)):
            p = px[x, y]
            c_r += p[0]; c_g += p[1]; c_b += p[2]; cnt += 1
    c_r /= max(1, cnt); c_g /= max(1, cnt); c_b /= max(1, cnt)

    dist_bg_centro = ((bg_r - c_r)**2 + (bg_g - c_g)**2 + (bg_b - c_b)**2) ** 0.5
    if tenia_caja_ia and dist_bg_centro < 42:
        return im

    def pixel_parece_credencial(p):
        d_bg = ((p[0] - bg_r)**2 + (p[1] - bg_g)**2 + (p[2] - bg_b)**2) ** 0.5
        brillo = (p[0] + p[1] + p[2]) / 3.0
        brillo_bg = (bg_r + bg_g + bg_b) / 3.0
        return d_bg > max(24.0, dist_bg_centro * 0.35) or abs(brillo - brillo_bg) > 24.0

    umbral_fila = 0.07 if tenia_caja_ia else 0.12
    max_trim = 0.12 if tenia_caja_ia else 0.42
    top, bottom, left, right = 0, h - 1, 0, w - 1

    while top < int(h * max_trim):
        frac = sum(1 for x in range(int(w * 0.08), int(w * 0.92)) if pixel_parece_credencial(px[x, top])) / max(1, int(w * 0.84))
        if frac > umbral_fila:
            break
        top += 1

    while bottom > int(h * (1.0 - max_trim)) and bottom > top + 20:
        frac = sum(1 for x in range(int(w * 0.08), int(w * 0.92)) if pixel_parece_credencial(px[x, bottom])) / max(1, int(w * 0.84))
        if frac > umbral_fila:
            break
        bottom -= 1

    while left < int(w * max_trim):
        frac = sum(1 for y in range(top, bottom + 1) if pixel_parece_credencial(px[left, y])) / max(1, bottom - top + 1)
        if frac > umbral_fila:
            break
        left += 1

    while right > int(w * (1.0 - max_trim)) and right > left + 20:
        frac = sum(1 for y in range(top, bottom + 1) if pixel_parece_credencial(px[right, y])) / max(1, bottom - top + 1)
        if frac > umbral_fila:
            break
        right -= 1

    x1 = max(0, int((left / float(w)) * W_orig))
    y1 = max(0, int((top / float(h)) * H_orig))
    x2 = min(W_orig, int(((right + 1) / float(w)) * W_orig))
    y2 = min(H_orig, int(((bottom + 1) / float(h)) * H_orig))

    if x2 - x1 > W_orig * 0.25 and y2 - y1 > H_orig * 0.25:
        return im.crop((x1, y1, x2, y2))
    return im

def recortar_bloque_activo_pagina(im):
    W_orig, H_orig = im.size
    if W_orig < 80 or H_orig < 80:
        return im
    escala = 300.0 / max(W_orig, H_orig)
    w, h = max(40, int(W_orig * escala)), max(40, int(H_orig * escala))
    bilinear = getattr(Image, "Resampling", Image).BILINEAR
    small = im.resize((w, h), bilinear).convert("RGB")
    px = small.load()
    muestras_borde = []
    for x in range(w):
        muestras_borde.append(px[x, 0])
        muestras_borde.append(px[x, h - 1])
    for y in range(h):
        muestras_borde.append(px[0, y])
        muestras_borde.append(px[w - 1, y])
    muestras_borde.sort(key=lambda p: p[0] + p[1] + p[2])
    mid = muestras_borde[len(muestras_borde) // 2]
    bg_r, bg_g, bg_b = float(mid[0]), float(mid[1]), float(mid[2])
    def NoEsFondo(p):
        d = ((p[0] - bg_r)**2 + (p[1] - bg_g)**2 + (p[2] - bg_b)**2) ** 0.5
        return d > 30.0
    top, bottom, left, right = 0, h - 1, 0, w - 1
    while top < int(h * 0.85):
        cnt = sum(1 for x in range(w) if NoEsFondo(px[x, top]))
        if cnt > max(2, int(w * 0.05)): break
        top += 1
    while bottom > top + 15:
        cnt = sum(1 for x in range(w) if NoEsFondo(px[x, bottom]))
        if cnt > max(2, int(w * 0.05)): break
        bottom -= 1
    while left < int(w * 0.85):
        cnt = sum(1 for y in range(top, bottom + 1) if NoEsFondo(px[left, y]))
        if cnt > max(2, int((bottom - top + 1) * 0.05)): break
        left += 1
    while right > left + 15:
        cnt = sum(1 for y in range(top, bottom + 1) if NoEsFondo(px[right, y]))
        if cnt > max(2, int((bottom - top + 1) * 0.05)): break
        right -= 1
    left = max(0, left - 1)
    top = max(0, top - 1)
    right = min(w - 1, right + 1)
    bottom = min(h - 1, bottom + 1)
    x1 = max(0, int((left / float(w)) * W_orig))
    y1 = max(0, int((top / float(h)) * H_orig))
    x2 = min(W_orig, int(((right + 1) / float(w)) * W_orig))
    y2 = min(H_orig, int(((bottom + 1) / float(h)) * H_orig))
    if x2 - x1 > W_orig * 0.15 and y2 - y1 > H_orig * 0.08:
        return im.crop((x1, y1, x2, y2))
    return im

def preparar_credencial(im, resample_mode, info_recorte=None):
    tenia_caja = False
    borde_sup = ""
    if isinstance(info_recorte, dict):
        borde_sup = str(info_recorte.get("bordeSuperior") or "").lower().strip()
        caja = info_recorte.get("caja")
        if isinstance(caja, list) and len(caja) == 4:
            try:
                ymin, xmin, ymax, xmax = [float(v) for v in caja]
                if max(ymin, xmin, ymax, xmax) <= 1.0:
                    ymin, xmin, ymax, xmax = ymin * 1000.0, xmin * 1000.0, ymax * 1000.0, xmax * 1000.0
                y1, y2 = min(ymin, ymax), max(ymin, ymax)
                x1, x2 = min(xmin, xmax), max(xmin, xmax)
                bw, bh = x2 - x1, y2 - y1
                if bw > 35 and bh > 35 and (bw < 995 or bh < 995):
                    x1 = max(0.0, x1 - bw * 0.008)
                    x2 = min(1000.0, x2 + bw * 0.008)
                    y1 = max(0.0, y1 - bh * 0.008)
                    y2 = min(1000.0, y2 + bh * 0.008)
                    W, H = im.size
                    left = max(0, int((x1 / 1000.0) * W))
                    top = max(0, int((y1 / 1000.0) * H))
                    right = min(W, int((x2 / 1000.0) * W))
                    bottom = min(H, int((y2 / 1000.0) * H))
                    if right - left > 40 and bottom - top > 40:
                        im = im.crop((left, top, right, bottom))
                        tenia_caja = True
            except Exception:
                pass

    im = detectar_y_recortar_fondo_pil(im, tenia_caja_ia=tenia_caja)

    if borde_sup == "derecha":
        im = im.rotate(90, expand=True)
    elif borde_sup == "izquierda":
        im = im.rotate(270, expand=True)
    elif borde_sup == "abajo":
        im = im.rotate(180, expand=True)
    elif im.height > im.width * 1.04:
        im = im.rotate(90, expand=True)

    if im.height > im.width * 1.04:
        im = im.rotate(90, expand=True)

    # 300 DPI exactos para tamano oficial de credencial (8.6 x 5.4 cm = 1016 x 638 px)
    CRED_W, CRED_H = 1016, 638
    return redimensionar_con_super_nitidez(im, CRED_W, CRED_H, resample_mode, es_credencial=True, forzar_hd=True)

def normalizar_caja_1000(caja):
    if not isinstance(caja, list) or len(caja) != 4:
        return None
    try:
        vals = [float(v) for v in caja]
        if max(vals) <= 1.0:
            vals = [v * 1000.0 for v in vals]
        return [min(vals[0], vals[2]), min(vals[1], vals[3]), max(vals[0], vals[2]), max(vals[1], vals[3])]
    except Exception:
        return None

def cajas_son_distintas(c1, c2):
    n1 = normalizar_caja_1000(c1)
    n2 = normalizar_caja_1000(c2)
    if not n1 or not n2:
        return False
    cy1, cx1 = (n1[0] + n1[2]) / 2.0, (n1[1] + n1[3]) / 2.0
    cy2, cx2 = (n2[0] + n2[2]) / 2.0, (n2[1] + n2[3]) / 2.0
    return abs(cy1 - cy2) > 95.0 or abs(cx1 - cx2) > 95.0

def _col_to_num(col_str):
    n = 0
    for ch in col_str:
        n = n * 26 + (ord(ch.upper()) - 64)
    return n

def _num_to_col(n):
    res = ""
    while n > 0:
        n, rem = divmod(n - 1, 26)
        res = chr(65 + rem) + res
    return res or "A"

def configurar_xlsx_impresion(ruta_xlsx, orientacion=None, ajuste_excel=None, Lineas_cuadricula=False, tamano_papel="carta"):
    try:
        if not os.path.exists(ruta_xlsx) or not zipfile.is_zipfile(ruta_xlsx):
            return "ERR"
        tmp_xlsx = ruta_xlsx + "_cfg.xlsx"
        orient_forzada = "landscape" if orientacion == "horizontal" else ("portrait" if orientacion == "vertical" else None)
        paper_code = "5" if str(tamano_papel or "").lower() == "oficio" else "1"
        requiere_recorte_pdf = False
        forzar_1_hoja_total = False

        with zipfile.ZipFile(ruta_xlsx, "r") as zin:
            archivos = {item.filename: zin.read(item.filename) for item in zin.infolist()}
            infolist = zin.infolist()

        wb_str = archivos.get("xl/workbook.xml", b"").decode("utf-8", errors="ignore")
        tenia_print_area = bool(re.search(r'name="_xlnm\.Print_Area"', wb_str))

        # Leer sharedStrings.xml para medir el ancho real del texto en cada columna (ej. encabezados largos)
        shared_strings = []
        if "xl/sharedStrings.xml" in archivos:
            try:
                ss_xml = archivos["xl/sharedStrings.xml"].decode("utf-8", errors="ignore")
                for m_si in re.finditer(r"<si\b[^>]*>(.*?)</si>", ss_xml, flags=re.DOTALL):
                    textos_t = re.findall(r"<t\b[^>]*>(.*?)</t>", m_si.group(1), flags=re.DOTALL)
                    shared_strings.append("".join(textos_t))
            except Exception:
                pass

        # Analizar cada hoja para detectar el rango real de celdas con contenido y el ancho visual real de las columnas
        rangos_hojas = {}
        anchos_visuales = {}
        anchos_col_sugeridos = {}
        hojas_xml_names = [f for f in archivos.keys() if f.startswith("xl/worksheets/sheet") and f.endswith(".xml")]
        for fname in hojas_xml_names:
            try:
                xml_str = archivos[fname].decode("utf-8", errors="ignore")
                min_r, max_r = 999999, 0
                min_c, max_c = 999999, 0
                max_len_col = {}
                celdas_por_fila = {}
                textos_celda = []
                for m_c in re.finditer(r'<c\b([^>]*)>(.*?)</c>', xml_str, flags=re.DOTALL):
                    attrs_c, inner = m_c.group(1), m_c.group(2)
                    m_ref = re.search(r'\br="([A-Z]+)(\d+)"', attrs_c)
                    if not m_ref:
                        continue
                    if "<v>" in inner or "<is>" in inner or "<f" in inner:
                        c_idx = _col_to_num(m_ref.group(1))
                        r_idx = int(m_ref.group(2))
                        if c_idx < min_c: min_c = c_idx
                        if c_idx > max_c: max_c = c_idx
                        if r_idx < min_r: min_r = r_idx
                        if r_idx > max_r: max_r = r_idx
                        celdas_por_fila[r_idx] = celdas_por_fila.get(r_idx, 0) + 1
                        val_txt = ""
                        m_t = re.search(r'\bt="([^"]+)"', attrs_c)
                        tipo_c = m_t.group(1) if m_t else ""
                        m_v = re.search(r"<v>(.*?)</v>", inner, flags=re.DOTALL)
                        if tipo_c == "s" and m_v:
                            try:
                                s_idx = int(m_v.group(1).strip())
                                if 0 <= s_idx < len(shared_strings):
                                    val_txt = shared_strings[s_idx]
                            except Exception:
                                pass
                        elif "<is>" in inner:
                            ts = re.findall(r"<t\b[^>]*>(.*?)</t>", inner, flags=re.DOTALL)
                            val_txt = "".join(ts)
                        elif m_v:
                            val_txt = m_v.group(1).strip()
                        if val_txt:
                            textos_celda.append((r_idx, c_idx, len(val_txt.strip())))
                for (r_idx, c_idx, l_txt) in textos_celda:
                    # Si la fila 1 o 2 solo tiene 1 celda con titulo general (ej. "Plant Report_Sucursal_Ejemplo"), no inflar la columna A
                    if r_idx <= 2 and celdas_por_fila.get(r_idx, 0) == 1 and max_c >= 3:
                        continue
                    if l_txt > max_len_col.get(c_idx, 0):
                        max_len_col[c_idx] = l_txt
                if max_r > 0:
                    for m_mg in re.finditer(r'<mergeCell\b[^>]*\bref="([A-Z]+)(\d+):([A-Z]+)(\d+)"', xml_str):
                        c1, r1 = _col_to_num(m_mg.group(1)), int(m_mg.group(2))
                        c2, r2 = _col_to_num(m_mg.group(3)), int(m_mg.group(4))
                        if r1 <= max_r + 3 and c1 >= max(1, min_c - 1):
                            if c2 > max_c: max_c = c2
                            if r2 > max_r: max_r = r2
                if max_r == 0:
                    for m_cell in re.finditer(r'<c\b[^>]*\br="([A-Z]+)(\d+)"', xml_str):
                        c_idx = _col_to_num(m_cell.group(1))
                        r_idx = int(m_cell.group(2))
                        if c_idx < min_c: min_c = c_idx
                        if c_idx > max_c: max_c = c_idx
                        if r_idx < min_r: min_r = r_idx
                        if r_idx > max_r: max_r = r_idx
                if max_r > 0 and min_c <= max_c:
                    rangos_hojas[fname] = (min_c, min_r, max_c, max_r)
                    mapa_w = {}
                    for m_col in re.finditer(r'<col\b[^>]*\bmin="(\d+)"[^>]*\bmax="(\d+)"[^>]*\bwidth="([\d.]+)"', xml_str):
                        try:
                            c_a, c_b, w_v = int(m_col.group(1)), int(m_col.group(2)), float(m_col.group(3))
                            for cc in range(max(1, c_a), min(200, c_b) + 1):
                                mapa_w[cc] = max(4.0, min(65.0, w_v))
                        except Exception:
                            pass
                    suma_w = 0.0
                    sug_cols = {}
                    for cc in range(min_c, max_c + 1):
                        w_texto = max(9.5, min(38.0, max_len_col.get(cc, 8) * 1.18 + 2.2))
                        w_efectivo = max(mapa_w.get(cc, 11.5), w_texto)
                        sug_cols[cc] = w_efectivo
                        suma_w += w_efectivo
                    anchos_visuales[fname] = suma_w
                    anchos_col_sugeridos[fname] = sug_cols
            except Exception:
                pass

        # Detectar si la tabla requiere ajuste de columnas o giro automatico a Horizontal (Landscape)
        es_tabla_ancha_o_cortada = False
        for fname_k, (min_c, min_r, max_c, max_r) in rangos_hojas.items():
            ancho_cols = max_c - min_c + 1
            w_vis = anchos_visuales.get(fname_k, ancho_cols * 11.5)
            if ancho_cols >= 4 or max_c >= 5 or w_vis >= 55.0 or max_r >= 20 or tenia_print_area:
                es_tabla_ancha_o_cortada = True
            if (0 < max_r <= 85 and len(hojas_xml_names) == 1) or (ajuste_excel in ("1_hoja", "todo_en_una", "una_hoja")):
                forzar_1_hoja_total = True

        if es_tabla_ancha_o_cortada or forzar_1_hoja_total or ajuste_excel in ("1_hoja", "todo_en_una", "una_hoja", "columnas"):
            requiere_recorte_pdf = True

        if "xl/workbook.xml" in archivos and (es_tabla_ancha_o_cortada or ajuste_excel in ("1_hoja", "todo_en_una", "una_hoja", "columnas")):
            try:
                def _reemplazar_print_area(m):
                    tag_open, contenido, tag_close = m.group(1), m.group(2), m.group(3)
                    m_ref = re.match(r"^([^!]+!)\$([A-Z]+)\$(\d+):\$([A-Z]+)\$(\d+)$", contenido.strip())
                    if m_ref and rangos_hojas:
                        prefijo_hoja = m_ref.group(1)
                        c_ini = _col_to_num(m_ref.group(2))
                        r_ini = int(m_ref.group(3))
                        c_fin_orig = _col_to_num(m_ref.group(4))
                        r_fin_orig = int(m_ref.group(5))
                        max_c_global = max(v[2] for v in rangos_hojas.values())
                        max_r_global = max(v[3] for v in rangos_hojas.values())
                        nuevo_c_fin = _num_to_col(max(c_fin_orig, max_c_global))
                        nuevo_r_fin = str(max(r_fin_orig, max_r_global))
                        return tag_open + prefijo_hoja + "$" + _num_to_col(c_ini) + "$" + str(r_ini) + ":$" + nuevo_c_fin + "$" + nuevo_r_fin + tag_close
                    return ""
                wb_nuevo = re.sub(r'(<definedName\b[^>]*name="_xlnm\.Print_Area"[^>]*>)(.*?)(</definedName>)', _reemplazar_print_area, wb_str, flags=re.DOTALL)
                wb_nuevo = re.sub(r'<definedName\b[^>]*name="_xlnm\.Print_Area"[^>]*/>', "", wb_nuevo)
                wb_nuevo = re.sub(r"<definedNames>\s*</definedNames>", "", wb_nuevo)
                archivos["xl/workbook.xml"] = wb_nuevo.encode("utf-8")
            except Exception:
                pass

        for fname in hojas_xml_names:
            try:
                xml_str = archivos[fname].decode("utf-8", errors="ignore")
                min_c, min_r, max_c, max_r = rangos_hojas.get(fname, (1, 1, 6, 30))
                ancho_cols = max_c - min_c + 1
                filas_activas = max(1, max_r - min_r + 1)
                w_vis = anchos_visuales.get(fname, ancho_cols * 11.5)
                es_tabla_horizontal = (ancho_cols >= 6) or (w_vis >= 68.0) or (ancho_cols >= 4 and w_vis >= 54.0 and filas_activas <= 45)
                necesita_ajuste_hoja = (ajuste_excel != "ninguno") and (es_tabla_horizontal or ancho_cols >= 4 or w_vis >= 52.0 or max_r >= 20 or tenia_print_area or (ajuste_excel in ("columnas", "1_hoja", "todo_en_una", "una_hoja")))

                if not necesita_ajuste_hoja and not orient_forzada and not Lineas_cuadricula and paper_code == "1":
                    continue

                # Auto-ajustar <cols> para que encabezados largos (ej. "Total String Capacity (kWp)") no se partan en 4 renglones
                sug_cols = anchos_col_sugeridos.get(fname)
                if necesita_ajuste_hoja and sug_cols:
                    tags_col = []
                    for cc, w_val in sorted(sug_cols.items()):
                        tags_col.append(f'<col min="{cc}" max="{cc}" width="{w_val:.2f}" customWidth="1"/>')
                    bloque_cols = "<cols>" + "".join(tags_col) + "</cols>"
                    if "<cols>" in xml_str or "<cols " in xml_str:
                        xml_str = re.sub(r"<cols\b[^>]*>.*?</cols>", bloque_cols, xml_str, count=1, flags=re.DOTALL)
                        xml_str = re.sub(r"<cols\b[^>]*/?>", bloque_cols, xml_str, count=1)
                    elif "<sheetData" in xml_str:
                        xml_str = xml_str.replace("<sheetData", bloque_cols + "<sheetData", 1)

                if necesita_ajuste_hoja:
                    xml_str = re.sub(r"<colBreaks[^>]*>.*?</colBreaks>", "", xml_str, flags=re.DOTALL)
                    xml_str = re.sub(r"<colBreaks[^>]*/?>", "", xml_str)
                    xml_str = re.sub(r"<rowBreaks[^>]*>.*?</rowBreaks>", "", xml_str, flags=re.DOTALL)
                    xml_str = re.sub(r"<rowBreaks[^>]*/?>", "", xml_str)

                fit_w = "1" if necesita_ajuste_hoja else None
                if necesita_ajuste_hoja:
                    if ajuste_excel in ("1_hoja", "todo_en_una", "una_hoja", "filas") or (0 < max_r <= 85):
                        fit_h = "1"
                    else:
                        fit_h = "0"
                else:
                    fit_h = None

                tenia_landscape = bool(re.search(r'<pageSetup\b[^>]*orientation="landscape"', xml_str))
                if orient_forzada:
                    orient_hoja = orient_forzada
                elif tenia_landscape or es_tabla_horizontal:
                    orient_hoja = "landscape"
                else:
                    orient_hoja = "portrait"

                # IMPORTANTE OOXML: <pageSetUpPr fitToPage="1"/> DEBE ir al final de <sheetPr> (despues de tabColor y outlinePr)
                if fit_w is not None:
                    if "<pageSetUpPr" in xml_str:
                        xml_str = re.sub(r"<pageSetUpPr[^>]*/?>", '<pageSetUpPr fitToPage="1"/>', xml_str)
                    elif "</sheetPr>" in xml_str:
                        xml_str = xml_str.replace("</sheetPr>", '<pageSetUpPr fitToPage="1"/></sheetPr>', 1)
                    elif re.search(r"<sheetPr[^>]*/>", xml_str):
                        xml_str = re.sub(r"<sheetPr([^>]*)/>", r'<sheetPr\1><pageSetUpPr fitToPage="1"/></sheetPr>', xml_str, count=1)
                    else:
                        xml_str = re.sub(r"(<worksheet[^>]*>)", r'\1<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>', xml_str, count=1)

                tag_po = '<printOptions gridLines="1" gridLinesSet="1" horizontalCentered="1" verticalCentered="1"/>' if Lineas_cuadricula else '<printOptions horizontalCentered="1" verticalCentered="1"/>'
                tag_pm = '<pageMargins left="0.18" right="0.18" top="0.18" bottom="0.18" header="0.08" footer="0.08"/>'
                attrs_ps = ['paperSize="' + paper_code + '"']
                if orient_hoja: attrs_ps.append('orientation="' + orient_hoja + '"')
                if fit_w is not None: attrs_ps.append('fitToWidth="' + fit_w + '"')
                if fit_h is not None: attrs_ps.append('fitToHeight="' + fit_h + '"')
                nuevo_ps = "<pageSetup " + " ".join(attrs_ps) + "/>"

                if "<printOptions" in xml_str:
                    xml_str = re.sub(r"<printOptions[^>]*/?>", tag_po, xml_str, count=1)
                if "<pageMargins" in xml_str:
                    if necesita_ajuste_hoja:
                        xml_str = re.sub(r"<pageMargins[^>]*/?>", tag_pm, xml_str, count=1)
                    if "<printOptions" not in xml_str:
                        xml_str = xml_str.replace("<pageMargins", tag_po + "<pageMargins", 1)
                else:
                    # Si el archivo XLSX no traia <pageMargins>, insertarlo en la posicion OOXML valida
                    bloque_insert = tag_po + tag_pm
                    if "</mergeCells>" in xml_str:
                        xml_str = xml_str.replace("</mergeCells>", "</mergeCells>" + bloque_insert, 1)
                    elif "</sheetData>" in xml_str:
                        xml_str = xml_str.replace("</sheetData>", "</sheetData>" + bloque_insert, 1)
                    elif "<sheetData/>" in xml_str:
                        xml_str = xml_str.replace("<sheetData/>", "<sheetData/>" + bloque_insert, 1)

                if "<pageSetup" in xml_str:
                    xml_str = re.sub(r"<pageSetup\b[^>]*>.*?</pageSetup>", nuevo_ps, xml_str, count=1, flags=re.DOTALL)
                    xml_str = re.sub(r"<pageSetup\b[^>]*/?>", nuevo_ps, xml_str, count=1)
                elif "</pageMargins>" in xml_str:
                    xml_str = xml_str.replace("</pageMargins>", "</pageMargins>" + nuevo_ps, 1)
                elif "<pageMargins" in xml_str:
                    xml_str = re.sub(r"(<pageMargins[^>]*/>)", r"\1" + nuevo_ps, xml_str, count=1)
                else:
                    xml_str = xml_str.replace("</worksheet>", nuevo_ps + "</worksheet>", 1)

                archivos[fname] = xml_str.encode("utf-8")
            except Exception:
                pass

        with zipfile.ZipFile(tmp_xlsx, "w", zipfile.ZIP_DEFLATED) as zout:
            for item in infolist:
                zout.writestr(item, archivos[item.filename])
        shutil.move(tmp_xlsx, ruta_xlsx)
        if forzar_1_hoja_total:
            return "OK_EXPANDIR_1HOJA"
        return "OK_EXPANDIR" if requiere_recorte_pdf else "OK"
    except Exception:
        return "ERR"

def optimizar_margenes_pdf_excel(ruta_pdf, tamano_papel="carta", forzar_una_hoja=False):
    # 1) Si forzar_una_hoja=True y LibreOffice aun asi dividio la tabla en varias paginas (ej. 2 a 6 hojas),
    #    recorta el contenido util de cada pagina y las une/ajusta en 1 SOLA HOJA (1 sola cara) a 300 DPI.
    # 2) Recorta el exceso de margen blanco exterior para aprovechar hasta el 94% de la hoja.
    try:
        if not os.path.exists(ruta_pdf):
            return False
        prefijo = ruta_pdf + "_xlpage"
        pngs = []
        renderizado_fitz = False
        try:
            import fitz
            doc_xl = fitz.open(ruta_pdf)
            if 1 <= len(doc_xl) <= 8:
                for idx_p, pg in enumerate(doc_xl):
                    pix = pg.get_pixmap(dpi=300, alpha=False)
                    im_p = Image.frombytes("RGB", (pix.width, pix.height), pix.samples)
                    ruta_p = f"{prefijo}_{idx_p+1:03d}.png"
                    im_p.save(ruta_p, "PNG")
                    pngs.append(ruta_p)
                renderizado_fitz = True
            doc_xl.close()
        except Exception:
            pngs = []
            renderizado_fitz = False

        if not renderizado_fitz:
            subprocess.run(["pdftoppm", "-png", "-r", "300", ruta_pdf, prefijo], timeout=35, check=False)
            pngs = sorted([os.path.join(os.path.dirname(ruta_pdf), f) for f in os.listdir(os.path.dirname(ruta_pdf)) if f.startswith(os.path.basename(prefijo)) and f.endswith(".png")])

        if not pngs or len(pngs) > 8:
            for p in pngs:
                try: os.remove(p)
                except Exception: pass
            return False
        resample_mode = getattr(Image, "Resampling", Image).LANCZOS
        recortes_paginas = []
        dims_originales = []
        for p in pngs:
            im = Image.open(p).convert("RGB")
            W, H = im.size
            dims_originales.append((W, H))
            gris = ImageOps.invert(im.convert("L"))
            mask = gris.point(lambda x: 255 if x > 10 else 0)
            bbox = mask.getbbox()
            if bbox:
                x1, y1, x2, y2 = bbox
                rec = im.crop((max(0, x1 - 10), max(0, y1 - 10), min(W, x2 + 10), min(H, y2 + 10)))
                recortes_paginas.append((im, rec, bbox))
            try: os.remove(p)
            except Exception: pass

        if not recortes_paginas:
            return False

        # Si se pidio o detecto tabla de 1 sola hoja pero LibreOffice genero 2 a 6 paginas, consolidar en 1 sola hoja
        if forzar_una_hoja and len(recortes_paginas) > 1:
            recs = [r[1] for r in recortes_paginas]
            total_h_vertical = sum(r.height for r in recs) + 16 * (len(recs) - 1)
            max_w_vertical = max(r.width for r in recs)
            # Unir los bloques verticalmente o en cuadricula 2xN segun sus proporciones
            lienzo = Image.new("RGB", (max_w_vertical, total_h_vertical), (255, 255, 255))
            y_cur = 0
            for r in recs:
                lienzo.paste(r, (0, y_cur))
                y_cur += r.height + 16
            es_horiz_final = lienzo.width > lienzo.height * 1.05
            if str(tamano_papel or "").lower() == "oficio":
                W_OUT, H_OUT = (4200, 2550) if es_horiz_final else (2550, 4200)
            else:
                W_OUT, H_OUT = (3300, 2550) if es_horiz_final else (2550, 3300)
            pad_x, pad_y = int(W_OUT * 0.03), int(H_OUT * 0.03)
            avail_w, avail_h = W_OUT - 2 * pad_x, H_OUT - 2 * pad_y
            sc = min(avail_w / float(max(1, lienzo.width)), avail_h / float(max(1, lienzo.height)))
            nw, nh = max(1, int(lienzo.width * sc)), max(1, int(lienzo.height * sc))
            work = redimensionar_con_super_nitidez(lienzo, nw, nh, resample_mode, es_credencial=False, forzar_hd=True)
            hoja_unica = Image.new("RGB", (W_OUT, H_OUT), (255, 255, 255))
            hoja_unica.paste(work, ((W_OUT - nw) // 2, (H_OUT - nh) // 2))
            tmp_out = ruta_pdf + "_xlexp.pdf"
            hoja_unica.save(tmp_out, "PDF", resolution=300.0, quality=97, subsampling=0)
            shutil.move(tmp_out, ruta_pdf)
            return True

        paginas_out = []
        hubo_expansion = False
        for (im, recorte, bbox) in recortes_paginas:
            W, H = im.size
            x1, y1, x2, y2 = bbox
            bw, bh = x2 - x1, y2 - y1
            ratio_w = bw / float(max(1, W))
            ratio_h = bh / float(max(1, H))
            if (ratio_w < 0.85 or ratio_h < 0.85) and (ratio_w > 0.22 and ratio_h > 0.18):
                pad_x = int(W * 0.028)
                pad_y = int(H * 0.028)
                avail_w, avail_h = W - 2 * pad_x, H - 2 * pad_y
                sc = min(avail_w / float(max(1, recorte.width)), avail_h / float(max(1, recorte.height)))
                if sc > 1.04:
                    nw, nh = max(1, int(recorte.width * sc)), max(1, int(recorte.height * sc))
                    work = redimensionar_con_super_nitidez(recorte, nw, nh, resample_mode, es_credencial=False, forzar_hd=True)
                    nueva_hoja = Image.new("RGB", (W, H), (255, 255, 255))
                    nueva_hoja.paste(work, ((W - nw) // 2, (H - nh) // 2))
                    im = nueva_hoja
                    hubo_expansion = True
            paginas_out.append(im)
        if hubo_expansion and paginas_out:
            tmp_out = ruta_pdf + "_xlexp.pdf"
            paginas_out[0].save(tmp_out, "PDF", resolution=300.0, quality=97, subsampling=0, save_all=True, append_images=paginas_out[1:])
            shutil.move(tmp_out, ruta_pdf)
            return True
        return False
    except Exception as exc_mq:
        sys.stderr.write(f"[maquetar_pdf_cm] ERROR: {exc_mq}\n")
        return False

EXTENSIONES_PERMITIDAS_ZIP = {".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".odt", ".ods", ".odp", ".rtf", ".txt", ".csv", ".jpg", ".jpeg", ".png", ".webp", ".bmp"}
MAX_ARCHIVOS_COMPRIMIDO = 250
MAX_BYTES_COMPRIMIDO = 1024 * 1024 * 1024

def extraer_archivo_comprimido(ruta_arch, dir_destino):
    # 3 Candados de Seguridad:
    # 1. Filtro estricto de extensiones (ignora .exe, .bat, .sh, .js, .vbs, __MACOSX, etc.)
    # 2. Limite amplio sin cuello de botella (hasta 250 archivos y 1 GB descomprimido)
    # 3. Proteccion anti Zip-Slip (extraccion plana con nombres seguros dentro de dir_destino)
    try:
        if not os.path.exists(ruta_arch):
            return {"ok": False, "error": "Archivo no encontrado"}
        os.makedirs(dir_destino, exist_ok=True)
        ext_arch = os.path.splitext(ruta_arch)[1].lower()
        extraidos = []
        ignorados = 0
        total_bytes = 0

        if ext_arch == ".zip" or zipfile.is_zipfile(ruta_arch):
            with zipfile.ZipFile(ruta_arch, "r") as zf:
                for info in sorted(zf.infolist(), key=lambda x: x.filename):
                    if info.is_dir():
                        continue
                    partes_ruta = info.filename.replace("\\", "/").split("/")
                    if any(p.startswith("__MACOSX") or p.startswith(".") or p == ".." for p in partes_ruta):
                        continue
                    nombre_base = os.path.basename(partes_ruta[-1])
                    if not nombre_base or nombre_base.startswith(".") or nombre_base.startswith("~$"):
                        continue
                    ext = os.path.splitext(nombre_base)[1].lower()
                    if ext not in EXTENSIONES_PERMITIDAS_ZIP:
                        ignorados += 1
                        continue
                    if len(extraidos) >= MAX_ARCHIVOS_COMPRIMIDO:
                        return {"ok": False, "error": "LIMITE_ARCHIVOS", "max": MAX_ARCHIVOS_COMPRIMIDO}
                    total_bytes += int(info.file_size or 0)
                    if total_bytes > MAX_BYTES_COMPRIMIDO:
                        return {"ok": False, "error": "LIMITE_TAMANO"}
                    nombre_seguro = re.sub(r"[^a-zA-Z0-9._-]", "_", nombre_base)
                    ruta_out = os.path.join(dir_destino, f"{len(extraidos)+1:02d}_{nombre_seguro}")
                    with zf.open(info, "r") as src, open(ruta_out, "wb") as dst:
                        copiados = 0
                        while True:
                            chunk = src.read(65536)
                            if not chunk: break
                            copiados += len(chunk)
                            if copiados > MAX_BYTES_COMPRIMIDO:
                                dst.close()
                                try: os.remove(ruta_out)
                                except Exception: pass
                                return {"ok": False, "error": "LIMITE_TAMANO"}
                            dst.write(chunk)
                    extraidos.append({"ruta": ruta_out, "nombre": nombre_base})
            return {"ok": True, "archivos": extraidos, "ignorados": ignorados}
        else:
            # Soporte para .rar mediante 7z, unrar, unar o bsdtar en una subcarpeta aislada
            sub_raw = os.path.join(dir_destino, "_raw_extract")
            os.makedirs(sub_raw, exist_ok=True)
            comandos_rar = [
                ["unrar", "e", "-y", "-idq", ruta_arch, sub_raw + "/"],
                ["7z", "e", "-y", f"-o{sub_raw}", ruta_arch],
                ["unar", "-q", "-f", "-D", "-o", sub_raw, ruta_arch],
                ["bsdtar", "-xf", ruta_arch, "-C", sub_raw],
                ["tar", "-xf", ruta_arch, "-C", sub_raw]
            ]
            exito_cmd = False
            for cmd in comandos_rar:
                try:
                    r = subprocess.run(cmd, timeout=60, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
                    if r.returncode == 0 or os.listdir(sub_raw):
                        exito_cmd = True
                        break
                except Exception:
                    continue
            if not exito_cmd:
                shutil.rmtree(sub_raw, ignore_errors=True)
                return {"ok": False, "error": "FORMATO_RAR_NO_SOPORTADO"}
            for root, _, files in os.walk(sub_raw):
                for f in sorted(files):
                    if f.startswith(".") or f.startswith("~$"):
                        continue
                    ruta_f = os.path.join(root, f)
                    ext = os.path.splitext(f)[1].lower()
                    if ext not in EXTENSIONES_PERMITIDAS_ZIP:
                        ignorados += 1
                        continue
                    if len(extraidos) >= MAX_ARCHIVOS_COMPRIMIDO:
                        shutil.rmtree(sub_raw, ignore_errors=True)
                        return {"ok": False, "error": "LIMITE_ARCHIVOS", "max": MAX_ARCHIVOS_COMPRIMIDO}
                    tam_f = os.path.getsize(ruta_f)
                    total_bytes += tam_f
                    if total_bytes > MAX_BYTES_COMPRIMIDO:
                        shutil.rmtree(sub_raw, ignore_errors=True)
                        return {"ok": False, "error": "LIMITE_TAMANO"}
                    nombre_seguro = re.sub(r"[^a-zA-Z0-9._-]", "_", f)
                    ruta_out = os.path.join(dir_destino, f"{len(extraidos)+1:02d}_{nombre_seguro}")
                    shutil.move(ruta_f, ruta_out)
                    extraidos.append({"ruta": ruta_out, "nombre": f})
            shutil.rmtree(sub_raw, ignore_errors=True)
            return {"ok": True, "archivos": extraidos, "ignorados": ignorados}
    except Exception as e:
        return {"ok": False, "error": str(e)}

def verificar_o_desbloquear_pdf(ruta_pdf, password=None, out_pdf=None):
    try:
        if not os.path.exists(ruta_pdf):
            return {"ok": False, "encriptado": False}
        if password is None:
            try:
                import fitz
                doc = fitz.open(ruta_pdf)
                needs = bool(doc.needs_pass)
                doc.close()
                return {"ok": True, "encriptado": needs}
            except Exception:
                pass
            # Solo verificar si requiere contrasena para abrirse
            try:
                r_info = subprocess.run(["pdfinfo", ruta_pdf], timeout=8, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
                err_txt = (r_info.stderr or b"").decode("utf-8", errors="ignore").lower()
                out_txt = (r_info.stdout or b"").decode("utf-8", errors="ignore").lower()
                if "incorrect password" in err_txt or "command line error" in err_txt and "password" in err_txt:
                    return {"ok": True, "encriptado": True}
                if r_info.returncode == 0 and "pages:" in out_txt:
                    return {"ok": True, "encriptado": False}
            except Exception:
                pass
            try:
                r_gs = subprocess.run(["gs", "-q", "-dNODISPLAY", "-dNOSAFER", "-c", f"({ruta_pdf}) (r) file runpdfbegin quit"], timeout=8, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
                comb = ((r_gs.stdout or b"") + b" " + (r_gs.stderr or b"")).decode("utf-8", errors="ignore").lower()
                if "password" in comb or "encrypted" in comb:
                    return {"ok": True, "encriptado": True}
            except Exception:
                pass
            return {"ok": True, "encriptado": False}
        else:
            # Desbloquear con la contrasena proporcionada por el cliente
            destino = out_pdf or (ruta_pdf + "_unlocked.pdf")
            try:
                import fitz
                doc = fitz.open(ruta_pdf)
                if not doc.needs_pass or doc.authenticate(str(password)):
                    doc.save(destino)
                    doc.close()
                    if os.path.exists(destino) and os.path.getsize(destino) > 100:
                        return {"ok": True, "desbloqueado": True, "ruta": destino}
                doc.close()
            except Exception:
                pass
            # Intento 1: qpdf
            try:
                r_q = subprocess.run(["qpdf", f"--password={password}", "--decrypt", ruta_pdf, destino], timeout=15, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
                if r_q.returncode == 0 and os.path.exists(destino) and os.path.getsize(destino) > 100:
                    return {"ok": True, "desbloqueado": True, "ruta": destino}
            except Exception:
                pass
            # Intento 2: pdftocairo con -upw / -opw
            try:
                r_c = subprocess.run(["pdftocairo", "-pdf", "-upw", str(password), "-opw", str(password), ruta_pdf, destino], timeout=20, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
                if r_c.returncode == 0 and os.path.exists(destino) and os.path.getsize(destino) > 100:
                    return {"ok": True, "desbloqueado": True, "ruta": destino}
            except Exception:
                pass
            # Intento 3: Ghostscript con -sPDFPassword
            try:
                r_g = subprocess.run(["gs", "-q", "-dNOPAUSE", "-dBATCH", "-sDEVICE=pdfwrite", f"-sPDFPassword={password}", f"-sOutputFile={destino}", ruta_pdf], timeout=20, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
                if r_g.returncode == 0 and os.path.exists(destino) and os.path.getsize(destino) > 100:
                    return {"ok": True, "desbloqueado": True, "ruta": destino}
            except Exception:
                pass
            return {"ok": False, "desbloqueado": False}
    except Exception as e:
        return {"ok": False, "error": str(e)}

def generar_vista_previa_pdf_nativa(in_pdf, out_jpg, gris=False, max_pags=8):
    try:
        if not in_pdf or not os.path.exists(in_pdf):
            return False
        resample = getattr(Image, "Resampling", Image).LANCZOS
        hojas = []
        try:
            import fitz
            doc = fitz.open(in_pdf)
            lim = min(len(doc), max(1, int(max_pags or 8)))
            for i in range(lim):
                pix = doc[i].get_pixmap(dpi=130, alpha=False)
                im = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)
                if gris:
                    im = ImageOps.grayscale(im).convert("RGB")
                hojas.append(ImageOps.expand(im, border=3, fill=(180, 184, 190)))
            doc.close()
        except Exception:
            hojas = []
        if not hojas:
            return False
        if len(hojas) == 1:
            canvas = ImageOps.expand(hojas[0], border=18, fill=(238, 240, 243))
            canvas.save(out_jpg, "JPEG", quality=88)
        else:
            cols = 2
            rows = (len(hojas) + 1) // 2
            tw = max(h.width for h in hojas)
            th = max(h.height for h in hojas)
            pad = 22
            cw = cols * tw + (cols + 1) * pad
            ch = rows * th + (rows + 1) * pad
            canvas = Image.new("RGB", (cw, ch), (235, 238, 242))
            for idx, h in enumerate(hojas):
                r = idx // cols
                c = idx % cols
                x = pad + c * (tw + pad) + (tw - h.width) // 2
                y = pad + r * (th + pad) + (th - h.height) // 2
                canvas.paste(h, (x, y))
            if canvas.width > 1600:
                sc = 1600.0 / canvas.width
                canvas = canvas.resize((1600, int(canvas.height * sc)), resample)
            canvas.save(out_jpg, "JPEG", quality=86)
        return os.path.exists(out_jpg) and os.path.getsize(out_jpg) > 100
    except Exception as exc_mq:
        sys.stderr.write(f"[maquetar_pdf_cm] ERROR: {exc_mq}\n")
        return False

def _calcular_grid_nup_optimo(k, W_pt, H_pt, sw, sh, pad_pt, gap_pt):
    mejor = (1, k)
    mejor_area = -1.0
    avail_w = max(20.0, W_pt - 2.0 * pad_pt)
    avail_h = max(20.0, H_pt - 2.0 * pad_pt)
    for cols in range(1, min(k, 6) + 1):
        rows = (k + cols - 1) // cols
        cw = (avail_w - gap_pt * (cols - 1)) / float(cols)
        ch = (avail_h - gap_pt * (rows - 1)) / float(rows)
        if cw <= 5 or ch <= 5:
            continue
        sc = min(cw / max(1.0, sw), ch / max(1.0, sh))
        area = (sw * sc) * (sh * sc)
        if area > mejor_area:
            mejor_area = area
            mejor = (cols, rows)
    return mejor

def maquetar_pdf_medidas_y_nup(data):
    try:
        import fitz
        PT_CM = 72.0 / 2.54
        W_CARTA_CM, H_CARTA_CM = 21.59, 27.94
        in_pdf = data.get("in_pdf")
        img_paths = data.get("imagenes") or []
        out_pdf = data["out_pdf"]
        medida_global = data.get("medida_global")
        medidas_por_pag = data.get("medidas_por_pagina") or {}
        modos_por_pag = data.get("modos_por_pagina") or {}
        nup_raw = data.get("nup")
        nup = 0 if str(nup_raw).lower() in ("0", "todas", "todo_en_una") else int(nup_raw or 1)
        separar_hojas = bool(data.get("separar_hojas", False))
        sin_margenes = bool(data.get("sin_margenes", False))
        orientacion = data.get("orientacion")
        escaner = bool(data.get("escaner", False))
        escala_pct = float(data.get("escala_pct") or 100.0)
        resample_mode = getattr(Image, "Resampling", Image).LANCZOS

        src_doc = None
        items = []
        if in_pdf and os.path.exists(in_pdf):
            src_doc = fitz.open(in_pdf)
            for idx in range(len(src_doc)):
                items.append(("pdf", idx))
        elif img_paths:
            for p in img_paths:
                if p and os.path.exists(p):
                    items.append(("img", p))
        if not items:
            if src_doc:
                src_doc.close()
            return False

        doc_out = fitz.open()

        def obtener_dim_item(t_it, r_it):
            if t_it == "pdf":
                rc = src_doc[r_it].rect
                return max(1.0, rc.width), max(1.0, rc.height)
            im_tmp = ImageOps.exif_transpose(Image.open(r_it))
            w_i, h_i = im_tmp.size
            im_tmp.close()
            return float(max(1, w_i)), float(max(1, h_i))

        def dibujar_item(p_out, rect_box, t_it, r_it, idx_1b, rotar90=False, recortar_blanco=False, llenar_caja=False):
            modo_ind = str(modos_por_pag.get(str(idx_1b)) or "").lower()
            es_bn = modo_ind in ("bn", "b/n", "gris", "blanco y negro")
            sc_extra = max(0.1, min(1.0, escala_pct / 100.0))
            if sc_extra < 0.999:
                cx = (rect_box.x0 + rect_box.x1) * 0.5
                cy = (rect_box.y0 + rect_box.y1) * 0.5
                hw = rect_box.width * 0.5 * sc_extra
                hh = rect_box.height * 0.5 * sc_extra
                rect_box = fitz.Rect(cx - hw, cy - hh, cx + hw, cy + hh)

            if t_it == "pdf" and not escaner and not es_bn and not recortar_blanco and not llenar_caja:
                try:
                    sp = src_doc[r_it]
                    sw, sh = max(1.0, sp.rect.width), max(1.0, sp.rect.height)
                    eff_w, eff_h = (sh, sw) if rotar90 else (sw, sh)
                    sc = min(rect_box.width / eff_w, rect_box.height / eff_h)
                    dw, dh = eff_w * sc, eff_h * sc
                    sub_r = fitz.Rect(
                        rect_box.x0 + (rect_box.width - dw) * 0.5,
                        rect_box.y0 + (rect_box.height - dh) * 0.5,
                        rect_box.x0 + (rect_box.width + dw) * 0.5,
                        rect_box.y0 + (rect_box.height + dh) * 0.5,
                    )
                    p_out.show_pdf_page(sub_r, src_doc, r_it, rotate=(90 if rotar90 else 0), keep_proportion=True)
                    return
                except Exception as exc_vec:
                    sys.stderr.write(f"[maquetar_pdf_cm] show_pdf_page fallback p={r_it+1}: {exc_vec}\n")

            if t_it == "pdf":
                pix = src_doc[r_it].get_pixmap(dpi=250, alpha=False)
                im = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)
            else:
                im = ImageOps.exif_transpose(Image.open(r_it)).convert("RGB")
            if recortar_blanco:
                im = recortar_margen_blanco_imagen(im, 0.24)
            if rotar90:
                im = im.rotate(90, expand=True)
            if escaner:
                im = aplicar_filtro_escaner(im)
            else:
                im = mejorar_nitidez_impresion(im, factor_escala=1.06)
            if es_bn:
                im = ImageOps.grayscale(im).convert("RGB")

            target_px_w = max(60, int((rect_box.width / 72.0) * 300.0))
            target_px_h = max(60, int((rect_box.height / 72.0) * 300.0))
            if llenar_caja:
                im_fit = ImageOps.fit(im, (target_px_w, target_px_h), method=resample_mode)
                sub_r = rect_box
            else:
                sc = min(rect_box.width / max(1.0, float(im.width)), rect_box.height / max(1.0, float(im.height)))
                dw, dh = im.width * sc, im.height * sc
                nw_px = max(40, int((dw / 72.0) * 300.0))
                nh_px = max(40, int((dh / 72.0) * 300.0))
                im_fit = im.resize((nw_px, nh_px), resample_mode)
                sub_r = fitz.Rect(
                    rect_box.x0 + (rect_box.width - dw) * 0.5,
                    rect_box.y0 + (rect_box.height - dh) * 0.5,
                    rect_box.x0 + (rect_box.width + dw) * 0.5,
                    rect_box.y0 + (rect_box.height + dh) * 0.5,
                )
            buf = io.BytesIO()
            im_fit.save(buf, format="JPEG", quality=94, subsampling=0)
            p_out.insert_image(sub_r, stream=buf.getvalue())
            buf.close()
            im_fit.close()
            im.close()

        tiene_medidas = (isinstance(medida_global, dict) and medida_global.get("ancho_cm") and medida_global.get("alto_cm")) or any(
            isinstance(v, dict) and v.get("ancho_cm") and v.get("alto_cm") for v in medidas_por_pag.values()
        )

        def flush_cola_cm(cola):
            if not cola:
                return
            pad_pt = (0.15 if sin_margenes else 0.70) * PT_CM
            gap_pt = (0.15 if sin_margenes else 0.45) * PT_CM
            pend = list(cola)
            while pend:
                w0_cm, h0_cm = pend[0][3], pend[0][4]
                usar_horiz = (orientacion == "horizontal") or (
                    orientacion != "vertical" and w0_cm > (W_CARTA_CM + 0.02) and w0_cm <= (H_CARTA_CM + 0.05) and h0_cm <= (W_CARTA_CM + 0.05)
                )
                W_PT = (H_CARTA_CM if usar_horiz else W_CARTA_CM) * PT_CM
                H_PT = (W_CARTA_CM if usar_horiz else H_CARTA_CM) * PT_CM

                if separar_hojas:
                    it_1 = pend.pop(0)
                    idx_1b, t_it, r_it, wc, hc, rot90, llenar_c = it_1
                    w_pt = min(W_PT, max(5.0, wc * PT_CM))
                    h_pt = min(H_PT, max(5.0, hc * PT_CM))
                    p_out = doc_out.new_page(width=W_PT, height=H_PT)
                    x0 = (W_PT - w_pt) * 0.5
                    y0 = (H_PT - h_pt) * 0.5
                    r_box = fitz.Rect(x0, y0, x0 + w_pt, y0 + h_pt)
                    dibujar_item(p_out, r_box, t_it, r_it, idx_1b, rotar90=rot90, recortar_blanco=sin_margenes, llenar_caja=llenar_c)
                    if wc < (W_CARTA_CM - 0.6) or hc < (H_CARTA_CM - 0.6):
                        p_out.draw_rect(r_box, color=(0.78, 0.81, 0.85), width=0.5)
                    continue

                avail_w = max(10.0, W_PT - 2.0 * pad_pt)
                avail_h = max(10.0, H_PT - 2.0 * pad_pt)
                filas = []
                used_h = 0.0
                while pend:
                    cand = pend[0]
                    w_pt = min(W_PT, max(5.0, cand[3] * PT_CM))
                    h_pt = min(H_PT, max(5.0, cand[4] * PT_CM))
                    if not filas:
                        filas.append([(pend.pop(0), w_pt, h_pt)])
                        used_h = h_pt
                    else:
                        cur_rw = sum(x[1] for x in filas[-1]) + gap_pt * len(filas[-1])
                        old_rh = max(x[2] for x in filas[-1])
                        new_rh = max(old_rh, h_pt)
                        delta_h = new_rh - old_rh
                        if (cur_rw + w_pt <= avail_w + 0.6) and (used_h + delta_h <= avail_h + 0.6):
                            filas[-1].append((pend.pop(0), w_pt, h_pt))
                            used_h += delta_h
                        elif (w_pt <= avail_w + 0.6) and (used_h + gap_pt + h_pt <= avail_h + 0.6):
                            filas.append([(pend.pop(0), w_pt, h_pt)])
                            used_h += gap_pt + h_pt
                        else:
                            break

                p_out = doc_out.new_page(width=W_PT, height=H_PT)
                total_h = sum(max(x[2] for x in f) for f in filas) + gap_pt * max(0, len(filas) - 1)
                y_cur = max(0.0, (H_PT - total_h) * 0.5)
                for fila in filas:
                    row_h = max(x[2] for x in fila)
                    row_w = sum(x[1] for x in fila) + gap_pt * max(0, len(fila) - 1)
                    x_cur = max(0.0, (W_PT - row_w) * 0.5)
                    for it_t, w_pt, h_pt in fila:
                        idx_1b, t_it, r_it, wc, hc, rot90, llenar_c = it_t
                        yb = y_cur + (row_h - h_pt) * 0.5
                        r_box = fitz.Rect(x_cur, yb, x_cur + w_pt, yb + h_pt)
                        dibujar_item(p_out, r_box, t_it, r_it, idx_1b, rotar90=rot90, recortar_blanco=sin_margenes, llenar_caja=llenar_c)
                        if wc < (W_CARTA_CM - 0.6) or hc < (H_CARTA_CM - 0.6):
                            p_out.draw_rect(r_box, color=(0.78, 0.81, 0.85), width=0.5)
                        x_cur += w_pt + gap_pt
                    y_cur += row_h + gap_pt

        if tiene_medidas:
            cola_cm = []
            for idx_0, (t_it, r_it) in enumerate(items):
                idx_1b = idx_0 + 1
                if str(idx_1b) in medidas_por_pag:
                    v_p = medidas_por_pag[str(idx_1b)]
                    regla = v_p if (isinstance(v_p, dict) and v_p.get("ancho_cm") and v_p.get("alto_cm")) else None
                else:
                    regla = medida_global if (isinstance(medida_global, dict) and medida_global.get("ancho_cm") and medida_global.get("alto_cm")) else None

                if regla is None:
                    flush_cola_cm(cola_cm)
                    cola_cm = []
                    if t_it == "pdf" and not escaner and not orientacion and not sin_margenes and not modos_por_pag.get(str(idx_1b)) and abs(escala_pct - 100.0) < 0.5:
                        doc_out.insert_pdf(src_doc, from_page=r_it, to_page=r_it)
                    else:
                        sw, sh = obtener_dim_item(t_it, r_it)
                        es_h = (orientacion == "horizontal") or (orientacion is None and sw > sh * 1.06)
                        W_PT = (H_CARTA_CM if es_h else W_CARTA_CM) * PT_CM
                        H_PT = (W_CARTA_CM if es_h else H_CARTA_CM) * PT_CM
                        pad_n = 0.0 if sin_margenes else (0.55 * PT_CM)
                        p_out = doc_out.new_page(width=W_PT, height=H_PT)
                        rot_n = (es_h and sh > sw * 1.06) or (not es_h and sw > sh * 1.06) if orientacion in ("horizontal", "vertical") else False
                        dibujar_item(p_out, fitz.Rect(pad_n, pad_n, W_PT - pad_n, H_PT - pad_n), t_it, r_it, idx_1b, rotar90=rot_n, recortar_blanco=sin_margenes, llenar_caja=False)
                else:
                    wc_it = float(regla["ancho_cm"])
                    hc_it = float(regla["alto_cm"])
                    if bool(regla.get("auto_orientar", False)) and abs(wc_it - hc_it) >= 0.3:
                        try:
                            sw_a, sh_a = obtener_dim_item(t_it, r_it)
                            item_vert = (sh_a > sw_a * 1.08)
                            item_horiz = (sw_a > sh_a * 1.08)
                            if (item_vert and wc_it > hc_it) or (item_horiz and hc_it > wc_it):
                                wc_it, hc_it = hc_it, wc_it
                        except Exception:
                            pass
                    cola_cm.append((
                        idx_1b,
                        t_it,
                        r_it,
                        wc_it,
                        hc_it,
                        bool(regla.get("rotar90", False)),
                        bool(regla.get("llenar", False)),
                    ))
            flush_cola_cm(cola_cm)
        else:
            k_nup = len(items) if nup == 0 else max(1, nup)
            if k_nup >= 2:
                sw0, sh0 = obtener_dim_item(items[0][0], items[0][1])
                if orientacion == "horizontal":
                    es_h_sheet = True
                elif orientacion == "vertical":
                    es_h_sheet = False
                elif k_nup == 2:
                    es_h_sheet = (sh0 >= sw0)
                else:
                    es_h_sheet = (sw0 > sh0 * 1.08)
                W_PT = (H_CARTA_CM if es_h_sheet else W_CARTA_CM) * PT_CM
                H_PT = (W_CARTA_CM if es_h_sheet else H_CARTA_CM) * PT_CM
                pad_pt = (0.20 if sin_margenes else 0.65) * PT_CM
                gap_pt = (0.18 if sin_margenes else 0.42) * PT_CM
                cols, rows = _calcular_grid_nup_optimo(k_nup, W_PT, H_PT, sw0, sh0, pad_pt, gap_pt)
                cell_w = (W_PT - 2.0 * pad_pt - gap_pt * (cols - 1)) / float(cols)
                cell_h = (H_PT - 2.0 * pad_pt - gap_pt * (rows - 1)) / float(rows)
                for base_i in range(0, len(items), k_nup):
                    lote = items[base_i:base_i + k_nup]
                    p_out = doc_out.new_page(width=W_PT, height=H_PT)
                    for sub_i, (t_it, r_it) in enumerate(lote):
                        rr = sub_i // cols
                        cc = sub_i % cols
                        x0 = pad_pt + cc * (cell_w + gap_pt)
                        y0 = pad_pt + rr * (cell_h + gap_pt)
                        r_box = fitz.Rect(x0, y0, x0 + cell_w, y0 + cell_h)
                        dibujar_item(p_out, r_box, t_it, r_it, base_i + sub_i + 1, rotar90=False, recortar_blanco=sin_margenes, llenar_caja=False)
                        p_out.draw_rect(r_box, color=(0.82, 0.84, 0.88), width=0.4)
            else:
                for idx_0, (t_it, r_it) in enumerate(items):
                    idx_1b = idx_0 + 1
                    sw, sh = obtener_dim_item(t_it, r_it)
                    es_h = (orientacion == "horizontal") or (orientacion is None and sw > sh * 1.06)
                    W_PT = (H_CARTA_CM if es_h else W_CARTA_CM) * PT_CM
                    H_PT = (W_CARTA_CM if es_h else H_CARTA_CM) * PT_CM
                    pad_n = 0.0 if sin_margenes else (0.50 * PT_CM)
                    p_out = doc_out.new_page(width=W_PT, height=H_PT)
                    rot_n = ((es_h and sh > sw * 1.06) or (not es_h and sw > sh * 1.06)) if orientacion in ("horizontal", "vertical") else False
                    dibujar_item(p_out, fitz.Rect(pad_n, pad_n, W_PT - pad_n, H_PT - pad_n), t_it, r_it, idx_1b, rotar90=rot_n, recortar_blanco=sin_margenes, llenar_caja=False)

        if src_doc:
            src_doc.close()
        if len(doc_out) == 0:
            doc_out.close()
            return False
        tmp_out = out_pdf + ".mq_tmp.pdf"
        doc_out.save(tmp_out, garbage=3, deflate=True)
        doc_out.close()
        os.replace(tmp_out, out_pdf)
        return os.path.exists(out_pdf) and os.path.getsize(out_pdf) > 100
    except Exception as exc_mq:
        sys.stderr.write(f"[maquetar_pdf_cm] ERROR: {exc_mq}\n")
        return False

def main():
    data = json.loads(sys.stdin.read())
    resample_mode = getattr(Image, "Resampling", Image).LANCZOS
    if data.get("configurar_xlsx"):
        res_cfg = configurar_xlsx_impresion(data["ruta"], data.get("orientacion"), data.get("ajuste_excel"), data.get("cuadricula", False), data.get("tamano_papel", "carta"))
        print(res_cfg)
        return
    if data.get("optimizar_pdf_excel"):
        ok_exp = optimizar_margenes_pdf_excel(data["ruta_pdf"], data.get("tamano_papel", "carta"), bool(data.get("forzar_una_hoja", False)))
        print("OK" if ok_exp else "NOOP")
        return
    if data.get("extraer_comprimido"):
        res_zip = extraer_archivo_comprimido(data["ruta"], data["dir_destino"])
        print(json.dumps(res_zip))
        return
    if data.get("verificar_pdf_password"):
        res_pw = verificar_o_desbloquear_pdf(data["ruta_pdf"], data.get("password"), data.get("out_pdf"))
        print(json.dumps(res_pw))
        return
    if data.get("vista_previa_pdf"):
        ok_vp = generar_vista_previa_pdf_nativa(data["in_pdf"], data["out_jpg"], bool(data.get("gris", False)), int(data.get("max_pags") or 8))
        print("OK" if ok_vp else "ERR")
        return
    if data.get("maquetar_pdf_cm"):
        ok_mq = maquetar_pdf_medidas_y_nup(data)
        print("OK" if ok_mq else "ERR")
        return
    if data.get("nup_pdf"):
        files = data.get("files", [])
        out_pdf = data["out_pdf"]
        nup = int(data.get("nup") or 1)
        orient = data.get("orientacion")
        tam_papel = str(data.get("tamano_papel") or "carta").lower()
        escaner = bool(data.get("escaner", False))
        sin_margenes = bool(data.get("sin_margenes", False))
        escala_pct = float(data.get("escala_pct") or 100.0)
        DPI = 300.0
        W_BASE, H_BASE = (2550, 4050) if tam_papel == "oficio" else (2550, 3300)
        paginas = []
        imgs_cargadas = []
        for f in files:
            im = Image.open(f).convert("RGB")
            if escaner: im = aplicar_filtro_escaner(im)
            else: im = mejorar_nitidez_impresion(im, factor_escala=1.1, forzar_hd=True)
            imgs_cargadas.append(im)
        if nup == 2:
            W, H = (W_BASE, H_BASE) if orient != "horizontal" else (H_BASE, W_BASE)
            pad = 36 if sin_margenes else 90
            for i in range(0, len(imgs_cargadas), 2):
                par = imgs_cargadas[i:i+2]
                hoja = Image.new("RGB", (W, H), (255, 255, 255))
                if W < H:
                    slot_w, slot_h = W - 2 * pad, (H - 3 * pad) // 2
                    posiciones = [(pad, pad), (pad, 2 * pad + slot_h)]
                else:
                    slot_w, slot_h = (W - 3 * pad) // 2, H - 2 * pad
                    posiciones = [(pad, pad), (2 * pad + slot_w, pad)]
                for idx, im_p in enumerate(par):
                    if (slot_w > slot_h and im_p.height > im_p.width * 1.15) or (slot_h > slot_w and im_p.width > im_p.height * 1.15):
                        im_p = im_p.rotate(90, expand=True)
                    sc = min(slot_w / float(im_p.width), slot_h / float(im_p.height)) * (escala_pct / 100.0)
                    nw, nh = max(1, int(im_p.width * sc)), max(1, int(im_p.height * sc))
                    work = im_p.resize((nw, nh), resample_mode)
                    bx, by = posiciones[idx]
                    hoja.paste(work, (bx + (slot_w - nw) // 2, by + (slot_h - nh) // 2))
                paginas.append(hoja)
        elif nup == 4:
            W, H = (H_BASE, W_BASE) if orient == "horizontal" else (W_BASE, H_BASE)
            pad = 36 if sin_margenes else 80
            slot_w, slot_h = (W - 3 * pad) // 2, (H - 3 * pad) // 2
            posiciones = [(pad, pad), (2 * pad + slot_w, pad), (pad, 2 * pad + slot_h), (2 * pad + slot_w, 2 * pad + slot_h)]
            for i in range(0, len(imgs_cargadas), 4):
                lote = imgs_cargadas[i:i+4]
                hoja = Image.new("RGB", (W, H), (255, 255, 255))
                for idx, im_p in enumerate(lote):
                    sc = min(slot_w / float(im_p.width), slot_h / float(im_p.height)) * (escala_pct / 100.0)
                    nw, nh = max(1, int(im_p.width * sc)), max(1, int(im_p.height * sc))
                    work = im_p.resize((nw, nh), resample_mode)
                    bx, by = posiciones[idx]
                    hoja.paste(work, (bx + (slot_w - nw) // 2, by + (slot_h - nh) // 2))
                paginas.append(hoja)
        else:
            for im_p in imgs_cargadas:
                if sin_margenes:
                    im_p = recortar_margen_blanco_imagen(im_p, max_recorte_pct=0.20)
                es_h = (orient == "horizontal") or (orient is None and im_p.width > im_p.height * 1.05)
                W, H = (H_BASE, W_BASE) if es_h else (W_BASE, H_BASE)
                if (es_h and im_p.height > im_p.width) or (not es_h and im_p.width > im_p.height):
                    if orient in ("horizontal", "vertical"):
                        im_p = im_p.rotate(90, expand=True)
                hoja = Image.new("RGB", (W, H), (255, 255, 255))
                if sin_margenes and abs(escala_pct - 100.0) < 0.5:
                    rel_doc = (im_p.width / float(max(1, im_p.height))) / (W / float(H))
                    if 0.65 <= rel_doc <= 1.50:
                        nw, nh = W, H
                    else:
                        sc = min(W / float(max(1, im_p.width)), H / float(max(1, im_p.height)))
                        nw, nh = max(1, int(im_p.width * sc)), max(1, int(im_p.height * sc))
                    work = im_p.resize((nw, nh), resample_mode)
                    hoja.paste(work, ((W - nw) // 2, (H - nh) // 2))
                else:
                    pad = 0 if sin_margenes else 40
                    avail_w, avail_h = W - 2 * pad, H - 2 * pad
                    sc = min(avail_w / float(im_p.width), avail_h / float(im_p.height)) * (escala_pct / 100.0)
                    nw, nh = max(1, int(im_p.width * sc)), max(1, int(im_p.height * sc))
                    work = im_p.resize((nw, nh), resample_mode)
                    hoja.paste(work, ((W - nw) // 2, (H - nh) // 2))
                paginas.append(hoja)
        if paginas:
            paginas[0].save(out_pdf, "PDF", resolution=DPI, quality=97, subsampling=0, save_all=True, append_images=paginas[1:])
            print("OK")
        return
    if data.get("crear_blanca"):
        hoja = Image.new("RGB", (2550, 3300), (255, 255, 255))
        hoja.save(data["out_pdf"], "PDF", resolution=300.0)
        print("OK")
        return
    if data.get("miniatura_vision"):
        thumbs = []
        for p in data.get("imagenes", []):
            im = ImageOps.exif_transpose(Image.open(p)).convert("RGB")
            im = recortar_bloque_activo_pagina(im)
            im.thumbnail((768, 768), resample_mode)
            buf = io.BytesIO()
            im.save(buf, format="JPEG", quality=78)
            thumbs.append(base64.b64encode(buf.getvalue()).decode("ascii"))
        print(json.dumps({"ok": True, "thumbs": thumbs}))
        return
    img_paths = data["imagenes"]
    out_pdf = data["out_pdf"]
    tamano = data.get("tamano", "completa")
    tamanos_por_img = data.get("tamanos_por_imagen") or {}
    modos_por_img = data.get("modos_por_imagen") or {}
    orientacion_forzada = data.get("orientacion")
    tamano_papel = str(data.get("tamano_papel") or "carta").lower()
    separar_hojas = bool(data.get("separar_hojas", False))
    sin_margenes = bool(data.get("sin_margenes", False))
    escaner = data.get("escaner", False)
    duplex = data.get("duplex", False)
    duplicar_unica = data.get("duplicar_unica", False)
    recortes = data.get("recortes") or {}
    modo_rapido_lote = len(img_paths) >= 6
    paginas = []
    DPI_SALIDA = 300.0
    W_PORT, H_PORT = (2550, 4050) if tamano_papel == "oficio" else (2550, 3300)
    margin = 0 if sin_margenes else 130

    # Mapa de indice 1-based por ruta para aplicar modo Blanco y Negro individual por imagen cuando hay mezcla B/N + Color
    indice_por_ruta = {p: str(idx + 1) for idx, p in enumerate(img_paths)}
    def aplicar_modo_individual_si_corresponde(im, ruta_p):
        idx_s = indice_por_ruta.get(ruta_p, "")
        modo_ind = str(modos_por_img.get(idx_s) or modos_por_img.get(os.path.basename(ruta_p)) or "").lower()
        if modo_ind in ("bn", "b/n", "gris", "blanco y negro"):
            return ImageOps.grayscale(im).convert("RGB")
        return im

    def preparar_tarjetas_credencial_lista(lista_paths):
        tarjetas_listas = []
        for p in lista_paths:
            im = ImageOps.exif_transpose(Image.open(p)).convert("RGB")
            im = recortar_bloque_activo_pagina(im)
            info_rec = recortes.get(os.path.basename(p))
            caja_frente = info_rec.get("cajaFrente") if isinstance(info_rec, dict) else None
            caja_reverso = info_rec.get("cajaReverso") if isinstance(info_rec, dict) else None
            cant_lados = int(info_rec.get("cantidadLadosEnImagen") or 1) if isinstance(info_rec, dict) else 1
            if cajas_son_distintas(caja_frente, caja_reverso):
                info_f = {"caja": caja_frente, "bordeSuperior": (info_rec.get("bordeSuperiorFrente") or info_rec.get("bordeSuperior") or "arriba")}
                info_r = {"caja": caja_reverso, "bordeSuperior": (info_rec.get("bordeSuperiorReverso") or info_rec.get("bordeSuperior") or "arriba")}
                work_f = preparar_credencial(im.copy(), resample_mode, info_f)
                if escaner: work_f = aplicar_filtro_escaner(work_f)
                work_f = aplicar_modo_individual_si_corresponde(work_f, p)
                tarjetas_listas.append(work_f)
                work_r = preparar_credencial(im.copy(), resample_mode, info_r)
                if escaner: work_r = aplicar_filtro_escaner(work_r)
                work_r = aplicar_modo_individual_si_corresponde(work_r, p)
                tarjetas_listas.append(work_r)
            elif cant_lados == 2 or (isinstance(info_rec, dict) and str(info_rec.get("lado") or "").lower() == "ambos"):
                if im.height >= im.width * 0.85:
                    mitad1 = im.crop((0, 0, im.width, im.height // 2))
                    mitad2 = im.crop((0, im.height // 2, im.width, im.height))
                else:
                    mitad1 = im.crop((0, 0, im.width // 2, im.height))
                    mitad2 = im.crop((im.width // 2, 0, im.width, im.height))
                work_f = preparar_credencial(mitad1, resample_mode, None)
                if escaner: work_f = aplicar_filtro_escaner(work_f)
                work_f = aplicar_modo_individual_si_corresponde(work_f, p)
                tarjetas_listas.append(work_f)
                work_r = preparar_credencial(mitad2, resample_mode, None)
                if escaner: work_r = aplicar_filtro_escaner(work_r)
                work_r = aplicar_modo_individual_si_corresponde(work_r, p)
                tarjetas_listas.append(work_r)
            else:
                work = preparar_credencial(im, resample_mode, info_rec)
                if escaner: work = aplicar_filtro_escaner(work)
                work = aplicar_modo_individual_si_corresponde(work, p)
                tarjetas_listas.append(work)
        return tarjetas_listas

    def render_credenciales_en_hojas(lista_paths):
        W, H = W_PORT, H_PORT
        pad_x_izq, pad_x_der, pad_y_top = 210, 1324, 280
        tarjetas_listas = preparar_tarjetas_credencial_lista(lista_paths)
        for i in range(0, len(tarjetas_listas), 2):
            par = tarjetas_listas[i:i+2]
            hoja = Image.new("RGB", (W, H), (255, 255, 255))
            hoja.paste(par[0], (pad_x_izq, pad_y_top))
            if len(par) > 1:
                hoja.paste(par[1], (pad_x_der, pad_y_top))
            paginas.append(hoja)

    def render_completa(p):
        im = ImageOps.exif_transpose(Image.open(p)).convert("RGB")
        if sin_margenes: im = recortar_margen_blanco_imagen(im, 0.26)
        if escaner: im = aplicar_filtro_escaner(im)
        im = aplicar_modo_individual_si_corresponde(im, p)
        es_horiz = (orientacion_forzada == "horizontal") or (orientacion_forzada is None and im.width > im.height * 1.08)
        W, H = (H_PORT, W_PORT) if es_horiz else (W_PORT, H_PORT)
        if orientacion_forzada == "horizontal" and im.height > im.width * 1.08:
            im = im.rotate(90, expand=True)
        elif orientacion_forzada == "vertical" and im.width > im.height * 1.08:
            im = im.rotate(90, expand=True)
        hoja = Image.new("RGB", (W, H), (255, 255, 255))
        if sin_margenes:
            rel = (im.width / float(max(1, im.height))) / (W / float(H))
            if 0.62 <= rel <= 1.60:
                nw, nh = W, H
                work = redimensionar_con_super_nitidez(im, nw, nh, resample_mode, es_credencial=False, modo_rapido=modo_rapido_lote)
                hoja.paste(work, (0, 0))
            else:
                work = ImageOps.fit(im, (W, H), method=resample_mode)
                work = mejorar_nitidez_impresion(work, factor_escala=1.05, es_credencial=False)
                hoja.paste(work, (0, 0))
        else:
            avail_w, avail_h = W - 2 * margin, H - 2 * margin
            scale = min(avail_w / float(max(1, im.width)), avail_h / float(max(1, im.height)))
            nw, nh = max(1, int(im.width * scale)), max(1, int(im.height * scale))
            work = redimensionar_con_super_nitidez(im, nw, nh, resample_mode, es_credencial=False, modo_rapido=modo_rapido_lote)
            hoja.paste(work, ((W - nw) // 2, (H - nh) // 2))
        paginas.append(hoja)

    def render_lote_media(lista_p):
        W, H = W_PORT, H_PORT
        paso = 1 if (separar_hojas or duplex) else 2
        y_offsets = [0, H // 2] if sin_margenes else [margin + 60, (H // 2) + 40]
        max_w, max_h = (W, H // 2) if sin_margenes else (W - 2 * margin, (H // 2) - margin - 60)
        for i in range(0, len(lista_p), paso):
            grupo = lista_p[i:i+paso]
            hoja = Image.new("RGB", (W, H), (255, 255, 255))
            for idx, p in enumerate(grupo):
                im = ImageOps.exif_transpose(Image.open(p)).convert("RGB")
                if sin_margenes: im = recortar_margen_blanco_imagen(im, 0.22)
                if escaner: im = aplicar_filtro_escaner(im)
                im = aplicar_modo_individual_si_corresponde(im, p)
                if sin_margenes:
                    rel = (im.width / float(max(1, im.height))) / (max_w / float(max_h))
                    if 0.62 <= rel <= 1.60:
                        nw, nh = max_w, max_h
                    else:
                        scale = min(max_w / float(max(1, im.width)), max_h / float(max(1, im.height)))
                        nw, nh = max(1, int(im.width * scale)), max(1, int(im.height * scale))
                else:
                    scale = min(max_w / float(max(1, im.width)), max_h / float(max(1, im.height)))
                    nw, nh = max(1, int(im.width * scale)), max(1, int(im.height * scale))
                work = redimensionar_con_super_nitidez(im, nw, nh, resample_mode, es_credencial=False, modo_rapido=modo_rapido_lote)
                hoja.paste(work, ((W - nw) // 2, y_offsets[idx] + ((max_h - nh) // 2)))
            paginas.append(hoja)

    def render_lote_cuarto(lista_p):
        W, H = W_PORT, H_PORT
        paso = 1 if (separar_hojas or duplex) else 4
        gap_q = 0 if sin_margenes else 60
        avail_w, avail_h = W - 2 * margin, H - 2 * margin
        max_w, max_h = (avail_w - gap_q) // 2, (avail_h - gap_q) // 2
        quads = [
            (margin, margin),
            (margin + max_w + gap_q, margin),
            (margin, margin + max_h + gap_q),
            (margin + max_w + gap_q, margin + max_h + gap_q)
        ]
        for i in range(0, len(lista_p), paso):
            grupo = lista_p[i:i+paso]
            hoja = Image.new("RGB", (W, H), (255, 255, 255))
            for idx, p in enumerate(grupo):
                im = ImageOps.exif_transpose(Image.open(p)).convert("RGB")
                if sin_margenes: im = recortar_margen_blanco_imagen(im, 0.22)
                if escaner: im = aplicar_filtro_escaner(im)
                im = aplicar_modo_individual_si_corresponde(im, p)
                scale = min(max_w / float(max(1, im.width)), max_h / float(max(1, im.height)))
                nw, nh = max(1, int(im.width * scale)), max(1, int(im.height * scale))
                work = redimensionar_con_super_nitidez(im, nw, nh, resample_mode, es_credencial=False, modo_rapido=modo_rapido_lote)
                qx, qy = quads[idx]
                hoja.paste(work, (qx + (max_w - nw) // 2, qy + (max_h - nh) // 2))
            paginas.append(hoja)

    # Combinar en UNA MISMA HOJA cuando el cliente pide 1 o 2 credenciales/cuartos arriba y 1 media hoja abajo (salvo que pida hojas separadas)
    def render_combinado_misma_hoja(lista_cred, lista_cuarto, lista_media):
        W, H = W_PORT, H_PORT
        pad_x_izq, pad_x_der, pad_y_top = 210, 1324, 280
        max_w_med, max_h_med = W - 2 * margin, (H // 2) - margin - 60
        y_med_bottom = (H // 2) + 40
        avail_w_q, avail_h_q = W - 2 * margin, H - 2 * margin
        max_w_q, max_h_q = (avail_w_q - 60) // 2, (avail_h_q - 60) // 2
        quads_top = [(margin, margin), (margin + max_w_q + 60, margin)]
        tarjetas_cred = preparar_tarjetas_credencial_lista(lista_cred) if lista_cred else []
        while (tarjetas_cred or lista_cuarto) and lista_media:
            hoja = Image.new("RGB", (W, H), (255, 255, 255))
            # Mitad superior: hasta 2 credenciales o hasta 2 cuartos
            if tarjetas_cred:
                par_c = tarjetas_cred[:2]
                tarjetas_cred = tarjetas_cred[2:]
                hoja.paste(par_c[0], (pad_x_izq, pad_y_top))
                if len(par_c) > 1:
                    hoja.paste(par_c[1], (pad_x_der, pad_y_top))
            elif lista_cuarto:
                par_q = lista_cuarto[:2]
                lista_cuarto = lista_cuarto[2:]
                for idx_q, pq in enumerate(par_q):
                    im_q = ImageOps.exif_transpose(Image.open(pq)).convert("RGB")
                    if escaner: im_q = aplicar_filtro_escaner(im_q)
                    im_q = aplicar_modo_individual_si_corresponde(im_q, pq)
                    sc_q = min(max_w_q / float(max(1, im_q.width)), max_h_q / float(max(1, im_q.height)))
                    nw_q, nh_q = max(1, int(im_q.width * sc_q)), max(1, int(im_q.height * sc_q))
                    work_q = redimensionar_con_super_nitidez(im_q, nw_q, nh_q, resample_mode, es_credencial=False)
                    qx, qy = quads_top[idx_q]
                    hoja.paste(work_q, (qx + (max_w_q - nw_q) // 2, qy + (max_h_q - nh_q) // 2))
            # Mitad inferior: 1 imagen de media hoja
            pm = lista_media.pop(0)
            im_m = ImageOps.exif_transpose(Image.open(pm)).convert("RGB")
            if escaner: im_m = aplicar_filtro_escaner(im_m)
            im_m = aplicar_modo_individual_si_corresponde(im_m, pm)
            sc_m = min(max_w_med / float(max(1, im_m.width)), max_h_med / float(max(1, im_m.height)))
            nw_m, nh_m = max(1, int(im_m.width * sc_m)), max(1, int(im_m.height * sc_m))
            work_m = redimensionar_con_super_nitidez(im_m, nw_m, nh_m, resample_mode, es_credencial=False)
            hoja.paste(work_m, ((W - nw_m) // 2, y_med_bottom + ((max_h_med - nh_m) // 2)))
            paginas.append(hoja)
        # Si sobran credenciales, cuartos o medias, renderizarlos normalmente
        if tarjetas_cred:
            for i in range(0, len(tarjetas_cred), 2):
                par = tarjetas_cred[i:i+2]
                hoja = Image.new("RGB", (W, H), (255, 255, 255))
                hoja.paste(par[0], (pad_x_izq, pad_y_top))
                if len(par) > 1: hoja.paste(par[1], (pad_x_der, pad_y_top))
                paginas.append(hoja)
        if lista_cuarto: render_lote_cuarto(lista_cuarto)
        if lista_media: render_lote_media(lista_media)

    # Verificar si hay tamanos individuales por imagen (ej. imagen 1 en credencial y imagen 2 en media hoja)
    tamanos_asignados = []
    tam_fallback = tamano if tamano in ("completa", "media", "cuarto", "credencial") else "completa"
    for idx, p in enumerate(img_paths):
        t_ind = tamanos_por_img.get(str(idx + 1)) or tamanos_por_img.get(os.path.basename(p)) or tam_fallback
        tamanos_asignados.append((p, t_ind))

    if all(t == "credencial" for _, t in tamanos_asignados):
        render_credenciales_en_hojas(img_paths)
    else:
        buffer_media = []
        buffer_cuarto = []
        buffer_cred = []
        for p, t_ind in tamanos_asignados:
            if t_ind == "media":
                buffer_media.append(p)
            elif t_ind == "cuarto":
                buffer_cuarto.append(p)
            elif t_ind == "credencial":
                buffer_cred.append(p)
            else:
                if not separar_hojas and not duplex and buffer_media and (buffer_cred or buffer_cuarto):
                    render_combinado_misma_hoja(buffer_cred, buffer_cuarto, buffer_media)
                    buffer_cred, buffer_cuarto, buffer_media = [], [], []
                if buffer_media: render_lote_media(buffer_media); buffer_media = []
                if buffer_cuarto: render_lote_cuarto(buffer_cuarto); buffer_cuarto = []
                if buffer_cred: render_credenciales_en_hojas(buffer_cred); buffer_cred = []
                render_completa(p)
        if not separar_hojas and not duplex and buffer_media and (buffer_cred or buffer_cuarto):
            render_combinado_misma_hoja(buffer_cred, buffer_cuarto, buffer_media)
        else:
            if buffer_media: render_lote_media(buffer_media)
            if buffer_cuarto: render_lote_cuarto(buffer_cuarto)
            if buffer_cred: render_credenciales_en_hojas(buffer_cred)

        if duplex and len(paginas) == 1 and duplicar_unica and tamano != "credencial":
            paginas.append(paginas[0].copy())

    if paginas:
        paginas[0].save(out_pdf, "PDF", resolution=DPI_SALIDA, quality=98, subsampling=0, save_all=True, append_images=paginas[1:])
        print("OK")


def main_default():
    main()


def modo_preview_mosaic():
    data = json.loads(sys.stdin.read())
    files = data["files"]
    gris = bool(data.get("gris", False))
    out = data["out"]
    resample = getattr(Image, "Resampling", Image).LANCZOS
    hojas = []
    for f in files:
        with Image.open(f) as raw:
            im = raw.convert("RGB")
            if gris:
                im = ImageOps.grayscale(im).convert("RGB")
            borde = ImageOps.expand(im, border=3, fill=(185, 185, 185))
            hojas.append(borde)
    if not hojas:
        sys.exit(1)
    if len(hojas) == 1:
        canvas = ImageOps.expand(hojas[0], border=18, fill=(238, 240, 243))
        canvas.save(out, "JPEG", quality=88)
    else:
        cols = 2
        rows = (len(hojas) + 1) // 2
        tw = max(h.width for h in hojas)
        th = max(h.height for h in hojas)
        pad = 22
        cw = cols * tw + (cols + 1) * pad
        ch = rows * th + (rows + 1) * pad
        canvas = Image.new("RGB", (cw, ch), (235, 238, 242))
        for idx, h in enumerate(hojas):
            r = idx // cols
            c = idx % cols
            x = pad + c * (tw + pad) + (tw - h.width) // 2
            y = pad + r * (th + pad) + (th - h.height) // 2
            canvas.paste(h, (x, y))
        if canvas.width > 1600:
            sc = 1600.0 / canvas.width
            canvas = canvas.resize((1600, max(1, int(canvas.height * sc))), resample)
        canvas.save(out, "JPEG", quality=86)
    print("OK")

def modo_pdf_p1(pdf_path, out_path):
    try:
        import fitz
        doc = fitz.open(pdf_path)
        pix = doc[0].get_pixmap(dpi=150)
        pix.save(out_path)
        print("OK")
        return
    except Exception:
        pass
    try:
        import pypdfium2 as pdfium
        doc = pdfium.PdfDocument(pdf_path)
        im = doc[0].render(scale=2.0).to_pil()
        im.save(out_path, "JPEG", quality=88)
        print("OK")
        return
    except Exception:
        pass
    try:
        pref = os.path.join(tempfile.gettempdir(), f"p1_{os.getpid()}")
        subprocess.run(["pdftoppm", "-jpeg", "-r", "150", "-f", "1", "-l", "1", pdf_path, pref], timeout=15, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        cands = sorted(glob.glob(f"{pref}*.jpg"))
        if cands:
            shutil.move(cands[0], out_path)
            print("OK")
            return
    except Exception:
        pass
    sys.exit(1)

def _normalizar_pref_escaner(preferido=""):
    p = (preferido or os.environ.get("BOT_SCANNER_PREF") or "").strip()
    pl = p.lower()
    if not p or pl in ("impresora_bn", "default", "onenote", "microsoft print to pdf", "microsoft xps document writer", "fax"):
        return ""
    return p

def _tokens_y_marca_preferida(preferido):
    pl = (preferido or "").lower()
    marcas = {
        "samsung": ["samsung", "m407", "m337", "m387", "smfp", "xerox_mfp"],
        "epson": ["epson", "epkowa", "epson2", "utsushi", "imagescan"],
        "hp": ["hpaio", "hewlett", "hp ", "hp_", "hp-", "laserjet", "deskjet", "officejet", "smart tank", "envy"],
        "canon": ["canon", "pixma", "bjnp", "mf"],
        "brother": ["brother", "brscan", "dcp", "mfc"],
        "kyocera": ["kyocera", "ecosys", "taskalfa"],
        "ricoh": ["ricoh"],
        "lexmark": ["lexmark"],
        "xerox": ["xerox"],
    }
    marca_obj = ""
    tokens = []
    for m, keys in marcas.items():
        if any(k.strip() in pl for k in keys) or re.search(r"(?:^|[^a-z0-9])" + re.escape(m) + r"(?:$|[^a-z0-9])", pl):
            marca_obj = m
            tokens.extend([k.strip() for k in keys])
            break
    for tok in re.findall(r"[a-z0-9]{3,}", pl):
        if tok not in ("series", "printer", "impresora", "scanner", "escaner", "usb", "network", "local", "bn"):
            if tok not in tokens:
                tokens.append(tok)
    return marca_obj, tokens

def _elegir_candidato_sane(txt_l, preferido=""):
    """Selecciona el mejor dispositivo SANE respetando marca/equipo preferido y priorizando USB nativo sobre airscan."""
    pares = re.findall(r"device [`']([^`']+)[`']([^\r\n]*)", txt_l or "")
    if not pares:
        pares = [(c, "") for c in re.findall(r"device [`']([^`']+)[`']", txt_l or "")]
    candidatos = []
    for dev_uri, resto in pares:
        desc = f"{dev_uri} {resto}".lower()
        if any(x in desc for x in ("v4l", "camera", "webcam", "integrated")):
            continue
        candidatos.append((dev_uri.strip(), desc, resto.strip()))
    if not candidatos:
        return "", ""

    pref_clean = _normalizar_pref_escaner(preferido)
    marca_obj, tokens = _tokens_y_marca_preferida(pref_clean)

    def _puntaje_driver(dev_uri_l, desc_l):
        # Priorizar USB/nativos frente a airscan/escl para evitar capturar en impresora de red por accidente
        base = 0
        if "airscan" in dev_uri_l or dev_uri_l.startswith("escl:"):
            base -= 20
        elif "usb" in desc_l or dev_uri_l.startswith(("smfp:", "xerox_mfp:", "epkowa:", "epson2:", "hpaio:", "pixma:", "brother")):
            base += 30
        if any(k in desc_l for k in ("samsung", "m407", "m337", "m387", "smfp", "xerox_mfp")):
            base += 15
        elif any(k in desc_l for k in ("epson", "canon", "brother", "hpaio", "hp ", "kyocera", "ricoh", "lexmark")):
            base += 8
        return base

    if pref_clean and (tokens or marca_obj):
        coincidentes = []
        for idx, (dev_uri, desc_l, resto) in enumerate(candidatos):
            dl = dev_uri.lower()
            hits = sum(1 for t in tokens if t in desc_l)
            if hits > 0:
                score = hits * 100 + _puntaje_driver(dl, desc_l) - idx
                coincidentes.append((score, dev_uri, resto))
        if coincidentes:
            coincidentes.sort(key=lambda x: x[0], reverse=True)
            _, dev_win, resto_win = coincidentes[0]
            return dev_win, resto_win
        if marca_obj:
            return "", ""

    ordenados = []
    for idx, (dev_uri, desc_l, resto) in enumerate(candidatos):
        ordenados.append((_puntaje_driver(dev_uri.lower(), desc_l) - idx, dev_uri, resto))
    ordenados.sort(key=lambda x: x[0], reverse=True)
    _, dev_win, resto_win = ordenados[0]
    return dev_win, resto_win

def _detectar_escaner_sane(preferido=""):
    try:
        r = subprocess.run(["scanimage", "-L"], timeout=15, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        txt_l = ((r.stdout or b"") + b"\n" + (r.stderr or b"")).decode("utf-8", errors="ignore")
        dev, desc = _elegir_candidato_sane(txt_l, preferido)
        return dev, desc, txt_l
    except Exception:
        return "", "", ""

def modo_scan_warm(cache_path=None, preferido=""):
    ruta = cache_path or os.path.join(tempfile.gettempdir(), "bot_sane_fastcache.json")
    pref_clean = _normalizar_pref_escaner(preferido)
    marca_obj, _ = _tokens_y_marca_preferida(pref_clean)
    prev = {}
    if os.path.exists(ruta):
        try:
            with open(ruta, "r") as f:
                prev = json.load(f)
        except Exception:
            prev = {}
    dev = ""
    if prev.get("v") == 2 and (prev.get("pref") or "") == pref_clean:
        prev_dev = (prev.get("device") or "").strip()
        if prev_dev and not any(x in prev_dev.lower() for x in ("v4l", "camera")):
            if not marca_obj or marca_obj in prev_dev.lower() or any(t in prev_dev.lower() for t in _tokens_y_marca_preferida(pref_clean)[1]):
                dev = prev_dev
    elegido, desc_elegida, _ = _detectar_escaner_sane(pref_clean)
    if elegido:
        dev = elegido
    elif marca_obj:
        dev = ""
    opt_name = prev.get("opt_name") or "--source"
    adf_src = prev.get("adf_src") or "ADF"
    if dev:
        try:
            r2 = subprocess.run(["scanimage", "-d", dev, "--help"], timeout=8, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            txt_h = ((r2.stdout or b"") + b"\n" + (r2.stderr or b"")).decode("utf-8", errors="ignore")
            if "--doc-source" in txt_h: opt_name = "--doc-source"
            elif "--source" in txt_h: opt_name = "--source"
            if "ADF" in txt_h: adf_src = "ADF"
            elif "Automatic Document Feeder" in txt_h: adf_src = "Automatic Document Feeder"
            elif "ADF Front" in txt_h: adf_src = "ADF Front"
        except Exception:
            pass
    datos = {"v": 2, "pref": pref_clean, "device": dev, "desc": desc_elegida, "opt_name": opt_name, "adf_src": adf_src, "ts": int(time.time() * 1000)}
    try:
        with open(ruta + ".tmp", "w") as f:
            json.dump(datos, f)
        os.replace(ruta + ".tmp", ruta)
    except Exception:
        pass
    if dev:
        print("OK|" + dev)
    else:
        print("ERR|No se encontro el escaner" + (f" ({marca_obj})" if marca_obj else ""))

def modo_scan_capture(id_lote, forzar_cristal_flag, dpi_arg="300", preferido=""):
    from PIL import ImageChops
    forzar_cristal = (str(forzar_cristal_flag) == "1")
    dpi_req = "600" if str(dpi_arg) == "600" else "300"
    pref_clean = _normalizar_pref_escaner(preferido)
    marca_obj, tokens_pref = _tokens_y_marca_preferida(pref_clean)
    tmp_dir = tempfile.gettempdir()
    ruta_unica = os.path.join(tmp_dir, f"scan_{id_lote}_0001.tiff")
    ruta_cache = os.path.join(tmp_dir, "bot_sane_fastcache.json")
    cache = {}
    if os.path.exists(ruta_cache):
        try:
            with open(ruta_cache, "r") as fc:
                cache = json.load(fc)
        except Exception:
            cache = {}

    def _dev_es_compatible(dev_u):
        if not dev_u:
            return False
        dl = dev_u.lower()
        if any(x in dl for x in ("v4l", "camera", "webcam")):
            return False
        if marca_obj:
            return any(t in dl for t in tokens_pref)
        return True

    def guardar_cache(dev_val, opt_val, adf_val, desc_val=""):
        try:
            datos = {"v": 2, "pref": pref_clean, "device": dev_val or "", "desc": desc_val or "", "opt_name": opt_val or "--source", "adf_src": adf_val or "ADF", "ts": int(time.time() * 1000)}
            with open(ruta_cache + ".tmp", "w") as fc:
                json.dump(datos, fc)
            os.replace(ruta_cache + ".tmp", ruta_cache)
        except Exception:
            pass

    def obtener_tiffs_prefijo(pref):
        archivos = sorted(glob.glob(f"{pref}*.tiff"))
        validos = []
        for f in archivos:
            try:
                if os.path.getsize(f) > 1000:
                    validos.append(f)
            except Exception:
                pass
        return validos

    def obtener_tiffs():
        return obtener_tiffs_prefijo(os.path.join(tmp_dir, f"scan_{id_lote}_"))

    def son_casi_identicas_cama_plana(f1, f2):
        try:
            im1 = Image.open(f1).convert("L").resize((96, 96))
            im2 = Image.open(f2).convert("L").resize((96, 96))
            diff = ImageChops.difference(im1, im2)
            pxs = list(diff.getdata())
            prom = sum(pxs) / float(len(pxs) or 1)
            return prom < 1.35
        except Exception:
            return False

    cache_valido = (cache.get("v") == 2 and (cache.get("pref") or "") == pref_clean)
    dev_cached = (cache.get("device") or "").strip() if cache_valido else ""
    desc_cached = (cache.get("desc") or "").strip() if cache_valido else ""
    opt_cached = (cache.get("opt_name") or "").strip() if cache_valido else ""
    adf_cached = (cache.get("adf_src") or "").strip() if cache_valido else ""

    if dev_cached and not _dev_es_compatible(dev_cached + " " + desc_cached):
        dev_cached = ""
        desc_cached = ""

    if not dev_cached:
        dev_cached, desc_cached, _ = _detectar_escaner_sane(pref_clean)
        if dev_cached:
            guardar_cache(dev_cached, opt_cached, adf_cached, desc_cached)

    if not dev_cached:
        if marca_obj:
            print(f"ERR|No se encontro el escaner configurado ({marca_obj.upper()}). Verifica que este encendido y conectado por USB; por seguridad no se uso otro escaner.")
        else:
            print("ERR|No se detecto ningun escaner SANE/USB conectado. Verifica que este encendido.")
        return

    def armar_base_scanimage(usar_dev=True):
        return ["scanimage", "-d", dev_cached]

    usar_dev_actual = True
    if not forzar_cristal:
        if opt_cached and adf_cached:
            intentos_adf = [(opt_cached, adf_cached)]
        else:
            intentos_adf = [("--source", "ADF"), ("--doc-source", "ADF"), ("--source", "Automatic Document Feeder"), ("--doc-source", "ADF Front")]

        idx_int = 0
        ya_reintento_usb_adf = False
        while idx_int < len(intentos_adf):
            opt_name, adf_src = intentos_adf[idx_int]
            reintentar_con_dev_nuevo = False
            reintentos_vacio = 0
            err_str = ""
            ruta_err = os.path.join(tmp_dir, f"scan_{id_lote}_err.log")

            for ronda in range(1, 50):
                pref_ronda = os.path.join(tmp_dir, f"scan_{id_lote}_r{ronda:02d}_")
                patron_ronda = f"{pref_ronda}%04d.tiff"
                cmd_adf = armar_base_scanimage(usar_dev_actual) + [opt_name, adf_src, "--resolution", "300", "--mode", "Color", "--format=tiff", f"--batch={patron_ronda}", "--batch-count=200"]
                abortado_por_bucle_cristal = False
                ya_verifico_cristal = False
                err_str = ""
                try:
                    with open(ruta_err, "wb") as f_err:
                        proc = subprocess.Popen(cmd_adf, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=f_err)
                        t0 = time.time()
                        while proc.poll() is None:
                            time.sleep(0.35)
                            if time.time() - t0 > 300:
                                proc.kill()
                                break
                            if ronda == 1 and not ya_verifico_cristal:
                                actuales_ronda = obtener_tiffs_prefijo(pref_ronda)
                                if len(actuales_ronda) >= 2:
                                    try:
                                        sz1 = os.path.getsize(actuales_ronda[0])
                                        sz2 = os.path.getsize(actuales_ronda[1])
                                    except Exception:
                                        sz1, sz2 = 0, 0
                                    if sz1 > 1000 and sz2 >= sz1 * 0.92:
                                        ya_verifico_cristal = True
                                        if son_casi_identicas_cama_plana(actuales_ronda[0], actuales_ronda[1]):
                                            abortado_por_bucle_cristal = True
                                            try: proc.terminate()
                                            except Exception: pass
                                            time.sleep(0.15)
                                            try: proc.kill()
                                            except Exception: pass
                                            for extra_f in actuales_ronda[1:]:
                                                try: os.remove(extra_f)
                                                except Exception: pass
                                            break
                        try: proc.wait(timeout=5)
                        except Exception:
                            try: proc.kill()
                            except Exception: pass
                    if os.path.exists(ruta_err):
                        with open(ruta_err, "rb") as fr:
                            err_str = fr.read().decode("utf-8", errors="ignore").lower()
                except Exception as e:
                    err_str = str(e).lower()
                    abortado_por_bucle_cristal = False
                finally:
                    try:
                        if os.path.exists(ruta_err): os.remove(ruta_err)
                    except Exception:
                        pass

                if ronda == 1 and not ya_reintento_usb_adf and ("open of device" in err_str or "no sane devices" in err_str or ("invalid argument" in err_str and dev_cached.lower() in err_str)):
                    ya_reintento_usb_adf = True
                    nuevo_dev, nuevo_desc, _ = _detectar_escaner_sane(pref_clean)
                    if nuevo_dev and nuevo_dev != dev_cached:
                        dev_cached = nuevo_dev
                        desc_cached = nuevo_desc
                        guardar_cache(dev_cached, opt_name, adf_src, desc_cached)
                        reintentar_con_dev_nuevo = True
                    break

                if abortado_por_bucle_cristal and ronda == 1:
                    tiffs_cristal = obtener_tiffs_prefijo(pref_ronda)
                    if len(tiffs_cristal) >= 1:
                        sys.stderr.write("DEV|" + dev_cached + "\n")
                        print("OK|Cristal (Cama plana)|" + "|".join(tiffs_cristal[:1]))
                        return

                tiffs_ronda = obtener_tiffs_prefijo(pref_ronda)
                if len(tiffs_ronda) > 0:
                    reintentos_vacio = 0
                    guardar_cache(dev_cached, opt_name, adf_src, desc_cached)
                    time.sleep(0.55)
                    continue

                if ronda > 1:
                    if ("out of documents" in err_str or "no document" in err_str or "empty" in err_str or "no paper" in err_str) or reintentos_vacio >= 1:
                        break
                    reintentos_vacio += 1
                    time.sleep(0.7)
                    continue
                else:
                    break

            if reintentar_con_dev_nuevo:
                continue

            tiffs_adf = obtener_tiffs()
            if len(tiffs_adf) > 0:
                sys.stderr.write("DEV|" + dev_cached + "\n")
                print("OK|Bandeja superior (ADF)|" + "|".join(tiffs_adf))
                return
            if "out of documents" in err_str or "no document" in err_str or "empty" in err_str or "no paper" in err_str:
                guardar_cache(dev_cached, opt_name, adf_src, desc_cached)
                break
            idx_int += 1

    err_flat = ""
    ya_reintento_usb_flat = False
    for intento_flat in range(3):
        cmd_flat = armar_base_scanimage(usar_dev_actual) + ["--resolution", dpi_req, "--mode", "Color", "--format=tiff"]
        try:
            with open(ruta_unica, "wb") as f_out:
                r_flat = subprocess.run(cmd_flat, stdout=f_out, stderr=subprocess.PIPE, timeout=90)
            err_flat = (r_flat.stderr or b"").decode("utf-8", errors="ignore").strip()
        except Exception as e:
            err_flat = str(e)
        tiffs_single = obtener_tiffs()
        if len(tiffs_single) > 0:
            sys.stderr.write("DEV|" + dev_cached + "\n")
            print("OK|Cristal (Cama plana)|" + "|".join(tiffs_single[:1]))
            return
        ef_low = err_flat.lower()
        if not ya_reintento_usb_flat and ("open of device" in ef_low or "no sane devices" in ef_low or ("invalid argument" in ef_low and dev_cached.lower() in ef_low)):
            ya_reintento_usb_flat = True
            nuevo_dev, nuevo_desc, _ = _detectar_escaner_sane(pref_clean)
            if nuevo_dev:
                dev_cached = nuevo_dev
                desc_cached = nuevo_desc
                guardar_cache(dev_cached, opt_cached, adf_cached, desc_cached)
                continue
        if dpi_req == "600":
            dpi_req = "300"
            continue
        break

    try:
        if os.path.exists(ruta_unica): os.remove(ruta_unica)
    except Exception:
        pass
    print("ERR|" + (err_flat or "Escaner no detectado o ocupado"))

def limpiar_raya_vertical_adf(im):
    try:
        W, H = im.size
        if W < 200 or H < 200:
            return im
        gray = im.convert("L")
        gpx = gray.load()
        ys = [int(H * (i / 60.0)) for i in range(1, 60)]
        cols_raya = set()
        for x in range(18, W - 18):
            hits = 0
            for y in ys:
                c = gpx[x, y]
                ref = (gpx[x - 16, y] + gpx[x + 16, y]) * 0.5
                if ref - c > 14:
                    hits += 1
            if hits >= int(len(ys) * 0.68):
                cols_raya.add(x)
        if not cols_raya:
            return im
        px = im.load()
        ordenadas = sorted(cols_raya)
        grupos = []
        for x in ordenadas:
            if not grupos or x > grupos[-1][1] + 4:
                grupos.append([x, x])
            else:
                grupos[-1][1] = x
        for x1, x2 in grupos:
            if (x2 - x1 + 1) <= 26:
                xl = max(0, x1 - 6)
                xr = min(W - 1, x2 + 6)
                span = float(max(1, xr - xl))
                for y in range(H):
                    pl = px[xl, y]
                    pr = px[xr, y]
                    for x in range(x1 - 4, x2 + 5):
                        if 0 <= x < W:
                            t = (x - xl) / span
                            px[x, y] = (
                                int(pl[0] * (1.0 - t) + pr[0] * t),
                                int(pl[1] * (1.0 - t) + pr[1] * t),
                                int(pl[2] * (1.0 - t) + pr[2] * t)
                            )
        return im
    except Exception:
        return im

def realzar_escaneo_hd(im):
    im = im.convert("RGB")
    im = limpiar_raya_vertical_adf(im)
    lut = []
    for i in range(256):
        if i >= 245:
            lut.append(255)
        else:
            norm = i / 245.0
            val = int(((norm ** 1.08) * 255.0) + 0.5)
            lut.append(max(0, min(255, val)))
    im = im.point(lut * 3)
    im = ImageEnhance.Color(im).enhance(1.06)
    im = im.filter(ImageFilter.UnsharpMask(radius=1.0, percent=115, threshold=3))
    return im

def modo_scan_pdf(out_pdf):
    import gc, io
    files = json.loads(sys.stdin.read())
    total_pags = len(files)
    if total_pags == 0:
        sys.exit(1)

    if total_pags <= 25:
        calidad_jpg, subsampling_val, max_w_cap = 85, 0, 0
    elif total_pags <= 60:
        calidad_jpg, subsampling_val, max_w_cap = 74, 1, 3200
    else:
        calidad_jpg, subsampling_val, max_w_cap = 62, 2, 2600

    # Ruta rapida y de minima RAM: PyMuPDF streaming pagina por pagina sin mantener imagenes abiertas
    try:
        import fitz
        doc_out = fitz.open()
        pags_ok = 0
        for idx, f in enumerate(files):
            try:
                with Image.open(f) as raw_im:
                    dpi_meta = raw_im.info.get("dpi")
                    dpi_val = 600.0 if ((isinstance(dpi_meta, tuple) and dpi_meta[0] >= 550) or raw_im.width >= 4200) else 300.0
                    im = realzar_escaneo_hd(raw_im)
                    if max_w_cap > 0 and im.width > max_w_cap:
                        ratio_cap = max_w_cap / float(im.width)
                        nh_cap = max(1, int(im.height * ratio_cap))
                        im = im.resize((max_w_cap, nh_cap), Image.Resampling.LANCZOS)
                        dpi_val = 300.0
                    w_pt = max(72.0, im.width * 72.0 / dpi_val)
                    h_pt = max(72.0, im.height * 72.0 / dpi_val)
                    buf = io.BytesIO()
                    im.save(buf, "JPEG", quality=calidad_jpg, subsampling=subsampling_val, optimize=True)
                    img_bytes = buf.getvalue()
                    buf.close()
                    im.close()
                    del im, buf
                    page = doc_out.new_page(width=w_pt, height=h_pt)
                    page.insert_image(page.rect, stream=img_bytes)
                    del img_bytes
                    pags_ok += 1
                    if (idx + 1) % 15 == 0:
                        gc.collect()
            except Exception:
                pass
        if pags_ok > 0:
            try:
                doc_out.save(out_pdf, garbage=4, deflate=True)
            except Exception:
                doc_out.save(out_pdf, deflate=True)
            doc_out.close()
            if os.path.exists(out_pdf) and os.path.getsize(out_pdf) > 100:
                print("OK|" + str(pags_ok))
                return
        else:
            doc_out.close()
    except Exception:
        pass

    # Respaldo sin PyMuPDF: PDFs individuales + pdfunite/qpdf (sin guardar todas las imagenes en RAM)
    pdfs_individuales = []
    for idx, f in enumerate(files):
        try:
            with Image.open(f) as raw_im:
                dpi_meta = raw_im.info.get("dpi")
                dpi_val = 600.0 if ((isinstance(dpi_meta, tuple) and dpi_meta[0] >= 550) or raw_im.width >= 4200) else 300.0
                im = realzar_escaneo_hd(raw_im)
                p_tmp = f"{out_pdf}_p{idx:04d}.pdf"
                im.save(p_tmp, "PDF", resolution=dpi_val, quality=calidad_jpg, subsampling=subsampling_val)
                im.close()
                pdfs_individuales.append(p_tmp)
                if (idx + 1) % 15 == 0:
                    gc.collect()
        except Exception:
            pass

    if not pdfs_individuales:
        sys.exit(1)

    if len(pdfs_individuales) == 1:
        shutil.move(pdfs_individuales[0], out_pdf)
    else:
        unir_lista_pdfs_nativo(pdfs_individuales, out_pdf)
        for p_tmp in pdfs_individuales:
            try:
                if os.path.exists(p_tmp): os.remove(p_tmp)
            except Exception:
                pass
    if os.path.exists(out_pdf) and os.path.getsize(out_pdf) > 100:
        print("OK|" + str(len(pdfs_individuales)))

def unir_lista_pdfs_nativo(lista_pdfs, out_pdf):
    # 1. PyMuPDF (fitz) con limpieza y deduplicacion profunda (garbage=4, clean=True) para evitar PDFs corruptos al unir varios archivos
    try:
        import fitz
        doc_out = fitz.open()
        for p in lista_pdfs:
            with fitz.open(p) as d:
                doc_out.insert_pdf(d)
        try:
            doc_out.save(out_pdf, garbage=4, deflate=True, clean=True)
        except Exception:
            doc_out.save(out_pdf, garbage=3, deflate=True)
        doc_out.close()
        if os.path.exists(out_pdf) and os.path.getsize(out_pdf) > 100:
            return True
    except Exception:
        pass
    # 2. pypdf / PyPDF2 si esta instalado
    for mod_name in ("pypdf", "PyPDF2"):
        try:
            mod = __import__(mod_name)
            merger = mod.PdfMerger() if hasattr(mod, "PdfMerger") else mod.PdfFileMerger()
            for p in lista_pdfs:
                merger.append(p)
            merger.write(out_pdf)
            merger.close()
            if os.path.exists(out_pdf) and os.path.getsize(out_pdf) > 100:
                return True
        except Exception:
            pass
    # 3. pdfunite / qpdf (Linux o Windows con poppler)
    for cmd in (["pdfunite"] + lista_pdfs + [out_pdf], ["qpdf", "--empty", "--pages"] + lista_pdfs + ["--", out_pdf]):
        try:
            r = subprocess.run(cmd, timeout=45, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            if r.returncode == 0 and os.path.exists(out_pdf) and os.path.getsize(out_pdf) > 100:
                return True
        except Exception:
            pass
    # 4. pypdfium2 + Pillow fallback universal en Windows
    try:
        import pypdfium2 as pdfium
        paginas_pil = []
        for p in lista_pdfs:
            doc = pdfium.PdfDocument(p)
            for page in doc:
                paginas_pil.append(page.render(scale=300.0/72.0).to_pil().convert("RGB"))
        if paginas_pil:
            paginas_pil[0].save(out_pdf, "PDF", resolution=300.0, quality=95, subsampling=0, save_all=True, append_images=paginas_pil[1:])
            if os.path.exists(out_pdf) and os.path.getsize(out_pdf) > 100:
                return True
    except Exception:
        pass
    return False

def modo_merge_pdfs(out_pdf):
    lista = json.loads(sys.stdin.read())
    if unir_lista_pdfs_nativo(lista, out_pdf):
        print("OK")
    else:
        sys.exit(1)

def modo_pdf_text(pdf_path):
    # Extraer texto del PDF en Windows/Linux sin requerir pdftotext
    try:
        import fitz
        doc = fitz.open(pdf_path)
        txt = "\n".join(page.get_text("text") for page in doc)
        print(txt)
        return
    except Exception:
        pass
    for mod_name in ("pypdf", "PyPDF2"):
        try:
            mod = __import__(mod_name)
            reader = mod.PdfReader(pdf_path) if hasattr(mod, "PdfReader") else mod.PdfFileReader(pdf_path)
            pages = reader.pages if hasattr(reader, "pages") else [reader.getPage(i) for i in range(reader.getNumPages())]
            txt = "\n".join((p.extract_text() or "") for p in pages)
            print(txt)
            return
        except Exception:
            pass
    try:
        with open(pdf_path, "rb") as f:
            raw = f.read().decode("latin-1", errors="ignore")
        print(raw)
    except Exception:
        pass

def modo_pdf_ink(pdf_path):
    try:
        import fitz
        doc = fitz.open(pdf_path)
        detalles = []
        for page in doc:
            pix = page.get_pixmap(dpi=45, alpha=False)
            w, h = pix.width, pix.height
            samples = pix.samples
            total_px = max(1, w * h)
            color_vivo = 0.0
            tinta_real = 0.0
            for idx in range(0, len(samples) - 2, 3):
                r = samples[idx]
                g = samples[idx + 1]
                b = samples[idx + 2]
                if r > 240 and g > 240 and b > 240:
                    continue
                diff = max(r, g, b) - min(r, g, b)
                if diff > 15:
                    color_vivo += 1.0
                    tinta_real += 1.0
                else:
                    brillo = (r + g + b) / 3.0
                    if brillo <= 205:
                        tinta_real += 1.0
                    else:
                        tinta_real += (242.0 - brillo) / 37.0
            pct_vivo = min(100.0, (color_vivo / total_px) * 100.0)
            pct_real = min(100.0, (tinta_real / total_px) * 100.0)
            detalles.append({
                "pctColor": round(pct_real, 1),
                "pctColorVivo": round(pct_vivo, 1)
            })
        doc.close()
        print(json.dumps({"ok": True, "paginas": detalles}))
    except Exception as e:
        print(json.dumps({"ok": False, "error": str(e)}))
        sys.exit(1)

def modo_pdf_extract(pdf_in, pdf_out):
    try:
        import fitz
        pages_1based = json.loads(sys.stdin.read())
        doc_in = fitz.open(pdf_in)
        doc_out = fitz.open()
        total = len(doc_in)
        for p in pages_1based:
            idx = int(p) - 1
            if 0 <= idx < total:
                doc_out.insert_pdf(doc_in, from_page=idx, to_page=idx)
        if len(doc_out) > 0:
            doc_out.save(pdf_out)
            doc_out.close()
            doc_in.close()
            print("OK")
        else:
            doc_out.close()
            doc_in.close()
            sys.exit(1)
    except Exception as e:
        print("ERR|" + str(e), file=sys.stderr)
        sys.exit(1)

def modo_pdf_to_pngs(pdf_in, out_dir, prefix, dpi_str="150", max_pages_str="0", gris_str="0"):
    try:
        import fitz
        dpi = max(45, min(600, int(dpi_str or "150")))
        max_pages = max(0, int(max_pages_str or "0"))
        usar_gris = str(gris_str or "0").strip() in ("1", "true", "gray", "gris")
        os.makedirs(out_dir, exist_ok=True)
        doc = fitz.open(pdf_in)
        limite = len(doc) if max_pages <= 0 else min(len(doc), max_pages)
        # Optimización inteligente USB para documentos grandes: 220 DPI en escala de grises mantiene texto láser nítido y acelera 4x el spooler USB
        if limite >= 6 and dpi > 220 and usar_gris:
            dpi = 220
        elif limite >= 12 and dpi > 240:
            dpi = 240
        cs = fitz.csGRAY if usar_gris else fitz.csRGB
        files = []
        for i in range(limite):
            pix = doc[i].get_pixmap(dpi=dpi, colorspace=cs, alpha=False)
            out_p = os.path.join(out_dir, f"{prefix}_{i+1:04d}.png")
            pix.save(out_p)
            files.append(out_p)
        doc.close()
        print(json.dumps({"ok": True, "files": files, "total": len(files)}))
    except Exception as e:
        print(json.dumps({"ok": False, "error": str(e)}))
        sys.exit(1)

def modo_pdf_count(pdf_in):
    try:
        import fitz
        doc = fitz.open(pdf_in)
        cnt = len(doc)
        doc.close()
        print("OK|" + str(cnt))
    except Exception:
        sys.exit(1)

def modo_pdf_split(pdf_in, out_dir, prefix):
    try:
        import fitz
        os.makedirs(out_dir, exist_ok=True)
        doc = fitz.open(pdf_in)
        files = []
        for idx in range(len(doc)):
            d1 = fitz.open()
            d1.insert_pdf(doc, from_page=idx, to_page=idx)
            out_p = os.path.join(out_dir, f"{prefix}_{idx+1}.pdf")
            d1.save(out_p)
            d1.close()
            files.append(out_p)
        doc.close()
        print(json.dumps({"ok": True, "files": files}))
    except Exception as e:
        print(json.dumps({"ok": False, "error": str(e)}))
        sys.exit(1)

def modo_compress_pdf(in_pdf, out_pdf, target_mb_str="13.5"):
    import gc, io
    try:
        import fitz
        target_bytes = int(float(target_mb_str) * 1024 * 1024)
        for dpi_try, q_try in ((165, 64), (135, 52), (110, 44)):
            doc_in = fitz.open(in_pdf)
            doc_out = fitz.open()
            for idx, page in enumerate(doc_in):
                pix = page.get_pixmap(dpi=dpi_try, alpha=False)
                im = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)
                buf = io.BytesIO()
                im.save(buf, "JPEG", quality=q_try, subsampling=1, optimize=True)
                img_bytes = buf.getvalue()
                buf.close()
                im.close()
                p_out = doc_out.new_page(width=page.rect.width, height=page.rect.height)
                p_out.insert_image(p_out.rect, stream=img_bytes)
                del pix, im, buf, img_bytes
                if (idx + 1) % 15 == 0:
                    gc.collect()
            doc_in.close()
            doc_out.save(out_pdf, garbage=4, deflate=True)
            doc_out.close()
            if os.path.exists(out_pdf) and os.path.getsize(out_pdf) <= target_bytes:
                break
        if os.path.exists(out_pdf) and os.path.getsize(out_pdf) > 100:
            print("OK")
            return
    except Exception:
        pass
    sys.exit(1)

if __name__ == "__main__":
    if len(sys.argv) >= 3 and sys.argv[1] == "--modo":
        modo = sys.argv[2]
        if modo == "preview-mosaic":
            modo_preview_mosaic()
        elif modo == "pdf-p1" and len(sys.argv) >= 5:
            modo_pdf_p1(sys.argv[3], sys.argv[4])
        elif modo == "scan-warm":
            modo_scan_warm(sys.argv[3] if len(sys.argv) >= 4 else None, sys.argv[4] if len(sys.argv) >= 5 else "")
        elif modo == "scan-capture" and len(sys.argv) >= 5:
            modo_scan_capture(
                sys.argv[3],
                sys.argv[4],
                sys.argv[5] if len(sys.argv) >= 6 else "300",
                sys.argv[6] if len(sys.argv) >= 7 else ""
            )
        elif modo == "scan-pdf" and len(sys.argv) >= 4:
            modo_scan_pdf(sys.argv[3])
        elif modo == "compress-pdf" and len(sys.argv) >= 5:
            modo_compress_pdf(sys.argv[3], sys.argv[4], sys.argv[5] if len(sys.argv) >= 6 else "13.5")
        elif modo == "merge-pdfs" and len(sys.argv) >= 4:
            modo_merge_pdfs(sys.argv[3])
        elif modo == "pdf-text" and len(sys.argv) >= 4:
            modo_pdf_text(sys.argv[3])
        elif modo == "pdf-ink" and len(sys.argv) >= 4:
            modo_pdf_ink(sys.argv[3])
        elif modo == "pdf-extract" and len(sys.argv) >= 5:
            modo_pdf_extract(sys.argv[3], sys.argv[4])
        elif modo == "pdf-to-pngs" and len(sys.argv) >= 6:
            modo_pdf_to_pngs(
                sys.argv[3],
                sys.argv[4],
                sys.argv[5],
                sys.argv[6] if len(sys.argv) >= 7 else "150",
                sys.argv[7] if len(sys.argv) >= 8 else "0",
                sys.argv[8] if len(sys.argv) >= 9 else "0"
            )
        elif modo == "pdf-count" and len(sys.argv) >= 4:
            modo_pdf_count(sys.argv[3])
        elif modo == "pdf-split" and len(sys.argv) >= 6:
            modo_pdf_split(sys.argv[3], sys.argv[4], sys.argv[5])
        else:
            sys.exit(1)
    else:
        main_default()
