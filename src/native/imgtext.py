#!/usr/bin/env python3
import os
import sys, json, struct, subprocess, functools, re
from PIL import Image, ImageDraw, ImageFont

@functools.lru_cache(maxsize=64)
def font_path(family, weight, font_style=None):
    fam = {"Netflix_Sans": "Noto Sans", "NetflixSans": "Noto Sans"}.get(family, family or "Noto Sans")
    w = (weight or "normal")
    style = "bold" if w in ("bold", "heavy", "black", 700, 800, 900) else ("light" if w in ("light", "thin") else "regular")
    if font_style in ("italic", "oblique"):
        style = ("bold italic" if style == "bold" else "italic")
    try:
        out = subprocess.run(["fc-match", "-f", "%{file}", f"{fam}:style={style}"], capture_output=True, text=True, timeout=5).stdout.strip()
        if out:
            return out
    except Exception:
        pass
    if sys.platform == "darwin":
        name = {"bold": "Arial Bold.ttf", "italic": "Arial Italic.ttf", "bold italic": "Arial Bold Italic.ttf"}.get(style, "Arial.ttf")
        return "/System/Library/Fonts/Supplemental/" + name
    _b = os.path.join(_BUNDLED_FONTS, "NotoSans-Regular.ttf")
    return _b if os.path.exists(_b) else "/usr/share/fonts/noto/NotoSans-Regular.ttf"

@functools.lru_cache(maxsize=512)
def load_font(path, px):
    try:
        return ImageFont.truetype(path, max(1, int(round(px))))
    except Exception:
        return ImageFont.load_default()

_NOTDEF = {}
_SENT = ("\ufffe", "\uffff", "\U0010fffd", "\u0378", "\u0ffe", "\u2fe0")
def _render(font, ch):
    im = Image.new("L", (96, 96), 0)
    ImageDraw.Draw(im).text((8, 8), ch, font=font, fill=255)
    return im.getbbox(), im.tobytes()

def has_glyph(font, key, ch):
    key = (key, getattr(font, 'size', 0))
    k = (key, ch)
    r = _NOTDEF.get(k)
    if r is not None:
        return r
    try:
        nds = _NOTDEF.get((key, None))
        if nds is None:
            nds = [_render(font, c)[1] for c in _SENT]; _NOTDEF[(key, None)] = nds
        bb, by = _render(font, ch)
        r = (bb is not None) and (by not in nds)
    except Exception:
        r = True
    _NOTDEF[k] = r
    return r

_HERE = os.path.dirname(os.path.abspath(__file__))
_BUNDLED_FONTS = os.path.join(_HERE, "..", "fonts")
_NOTO = _BUNDLED_FONTS + "/" if os.path.isdir(_BUNDLED_FONTS) else "/usr/share/fonts/noto/"
SYS_FALLBACK = [x for x in (_NOTO + n for n in ("NotoSansArabic-Regular.ttf","NotoSansHebrew-Regular.ttf","NotoSansDevanagari-Regular.ttf","NotoSansBengali-Regular.ttf","NotoSansGujarati-Regular.ttf","NotoSansGurmukhi-Regular.ttf","NotoSansKannada-Regular.ttf","NotoSansMalayalam-Regular.ttf","NotoSansOriya-Regular.ttf","NotoSansTamil-Regular.ttf","NotoSansTelugu-Regular.ttf","NotoSansThai-Regular.ttf","NotoSansGeorgian-Regular.ttf","NotoSansArmenian-Regular.ttf")) if os.path.exists(x)] + [x for x in (os.path.join(_BUNDLED_FONTS, "NotoSansCJK-Regular.ttc") if os.path.isdir(_BUNDLED_FONTS) else "/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc",) if os.path.exists(x)]

if sys.platform == "darwin":
    SYS_FALLBACK += [p for p in ("/System/Library/Fonts/Supplemental/Arial Unicode.ttf", "/System/Library/Fonts/PingFang.ttc") if os.path.exists(p)]

class Face:
    def __init__(self, r):
        px = r.get("size", 16)
        paths = [p for p in (r.get("fonts") or []) if p]
        if not paths:
            paths = [font_path(r.get("family"), r.get("weight"), r.get("style"))]
        self.fonts = [(p, load_font(p, px)) for p in paths]
        self.px = px
        self.ls = float(r.get('letterSpacing') or 0)
    def primary(self):
        return self.fonts[0][1]
    def pick(self, ch):
        if ch.isspace() or ord(ch) < 32:
            return self.fonts[0]
        for p, f in self.fonts:
            if has_glyph(f, p, ch):
                return (p, f)
        for fp in SYS_FALLBACK:
            f = load_font(fp, self.px)
            if has_glyph(f, fp, ch):
                self.fonts.append((fp, f))
                return (fp, f)
        return self.fonts[0]
    def runs(self, text):
        out = []
        for ch in text:
            p, f = self.pick(ch)
            if out and out[-1][0] is f:
                out[-1][1].append(ch)
            else:
                out.append([f, [ch]])
        return [(f, "".join(cs)) for f, cs in out]
    def length(self, d, text):
        c = self.__dict__.setdefault('_lc', {})
        v = c.get(text)
        if v is None:
            v = sum(d.textlength(t, font=f) for f, t in self.runs(text)) + self.ls * len(text)
            if len(c) < 20000: c[text] = v
        return v
    def metrics(self):
        asc, desc = self.primary().getmetrics()
        return asc, desc
    def draw(self, d, x, y, text, fill):
        for f, t in self.runs(text):
            if self.ls:
                for ch in t:
                    d.text((x, y), ch, font=f, fill=fill); x += d.textlength(ch, font=f) + self.ls
            else:
                d.text((x, y), t, font=f, fill=fill)
                x += d.textlength(t, font=f)

def parse_color(c, default=(255, 255, 255, 255)):
    if isinstance(c, str) and re.fullmatch(r"#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?", c):
        h = c[1:]
        if len(h) == 6: h += "ff"
        return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4, 6))
    if isinstance(c, dict):
        try:
            return tuple(max(0, min(255, int(c.get(k, 255)))) for k in ('r', 'g', 'b', 'a'))
        except (ValueError, TypeError, OverflowError):
            pass
    return default


def styled_spans(chars):
    spans = []
    for char, face, color in chars:
        if spans and spans[-1][1] is face and spans[-1][2] == color:
            spans[-1][0].append(char)
        else:
            spans.append([[char], face, color])
    return [(''.join(text), face, color) for text, face, color in spans]


def styled_width(draw, chars):
    return sum(face.length(draw, text) for text, face, _ in styled_spans(chars))


def trim_spaces(chars, left=False):
    result = list(chars)
    while result and result[0 if left else -1][0] in (' ', '\t', '\r'):
        result.pop(0 if left else -1)
    return result


class TextLayout:
    """One styled layout drives measurement, wrapping, ellipsis and rasterization."""
    def __init__(self, request, draw, width=None):
        self.base = Face(request)
        faces = {(1.0, False, False): self.base}
        chars = []
        source = request.get('textRuns')
        if not isinstance(source, list):
            # The JS bridge supplies parsed runs for rich input. This helper
            # never interprets arbitrary HTML, URLs, CSS or executable content.
            source = [{'text': str(request.get('text', ''))}]
        remaining = 65536
        for run in source[:8192]:
            if not isinstance(run, dict) or not isinstance(run.get('text'), str):
                continue
            scale = run.get('scale', 1)
            if not isinstance(scale, (int, float)) or not 0.5 <= scale <= 2:
                scale = 1
            bold, italic = run.get('bold') is True, run.get('italic') is True
            key = (float(scale), bold, italic)
            if key not in faces:
                options = dict(request, size=request.get('size', 16) * scale)
                if bold:
                    options['weight'] = 'bold'
                    options['fonts'] = request.get('fontsBold')
                if italic:
                    options['style'] = 'italic'
                    options['fonts'] = request.get('fontsBoldItalic' if bold else 'fontsItalic')
                faces[key] = Face(options)
            text = run['text'][:remaining]
            remaining -= len(text)
            color = run.get('color')
            color = parse_color(color) if isinstance(color, str) and re.fullmatch(r"#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?", color) else None
            chars.extend((char, faces[key], color) for char in text)
            if remaining <= 0:
                break
        paragraphs, current = [], []
        for char in chars:
            if char[0] == '\n':
                paragraphs.append(current); current = []
            else:
                current.append(char)
        paragraphs.append(current)
        self.lines = []
        wrap = bool(request.get('wrap')) and width is not None and width > 0
        for paragraph in paragraphs:
            if not wrap:
                self.lines.append(paragraph)
                continue
            tokens, token = [], []
            for char in paragraph:
                is_space = char[0] in (' ', '\t', '\r')
                if token and (token[-1][0] in (' ', '\t', '\r')) != is_space:
                    tokens.append(token); token = []
                token.append(char)
            if token: tokens.append(token)
            line = []
            for token in tokens:
                if line and styled_width(draw, line + token) > width + 1e-6:
                    self.lines.append(trim_spaces(line)); line = []
                    token = trim_spaces(token, left=True)
                if not line:
                    token = trim_spaces(token, left=True)
                for char in token:
                    if line and styled_width(draw, line + [char]) > width + 1e-6:
                        self.lines.append(trim_spaces(line)); line = []
                    line.append(char)
            self.lines.append(trim_spaces(line))
        first = max(0, min(65536, int(request.get('firstLine') or 0)))
        self.lines = self.lines[first:]
        maximum = request.get('maxLines')
        maximum = max(0, min(65536, int(maximum))) if isinstance(maximum, (int, float)) else 0
        hidden = bool(maximum and len(self.lines) > maximum)
        if maximum:
            self.lines = self.lines[:maximum]
        self.ellipsized = False
        truncate = request.get('truncation') not in (None, False, 0, '', 'none', 'clip')
        for i, line in enumerate(self.lines):
            needs = hidden and i == len(self.lines) - 1
            needs = needs or bool(width and styled_width(draw, line) > width and (maximum or truncate))
            if needs:
                selected = line[-1] if line else ('', self.base, None)
                ellipsis = ('…', selected[1], selected[2])
                line = trim_spaces(line)
                if width and styled_width(draw, line + [ellipsis]) > width:
                    low, high = 0, len(line)
                    while low < high:
                        middle = (low + high + 1) // 2
                        if styled_width(draw, line[:middle] + [ellipsis]) <= width:
                            low = middle
                        else:
                            high = middle - 1
                    line = trim_spaces(line[:low])
                if not width or styled_width(draw, [ellipsis]) <= width:
                    line.append(ellipsis)
                self.lines[i] = line
                self.ellipsized = True
        self.widths = [styled_width(draw, line) for line in self.lines]
        self.heights = []
        self.ascents = []
        base_asc, base_desc = self.base.metrics()
        for line in self.lines:
            metrics = [face.metrics() for _, face, _ in line] or [(base_asc, base_desc)]
            ascent = max([base_asc] + [v[0] for v in metrics])
            descent = max([base_desc] + [v[1] for v in metrics])
            self.ascents.append(ascent)
            self.heights.append(request.get('lineHeight') or ascent + descent)
        self.width = max(self.widths or [0])
        self.height = sum(self.heights)

    def draw_line(self, draw, index, x, y, fill, override_color=False):
        for text, face, color in styled_spans(self.lines[index]):
            ascent, _ = face.metrics()
            face.draw(draw, x, y + self.ascents[index] - ascent, text,
                      fill if override_color or color is None else color)
            x += face.length(draw, text)

def write_rgba(path, im):
    im = im.convert("RGBA")
    with open(path, "wb") as f:
        f.write(struct.pack("<II", im.width, im.height)); f.write(im.tobytes())

def do_mng(r, data):
    import io
    pos = 8; ticks = 100; delay_ticks = 4; frames = []; cur = None
    while pos < len(data):
        ln, = struct.unpack(">I", data[pos:pos + 4]); typ = data[pos + 4:pos + 8]; body = data[pos + 8:pos + 8 + ln]
        if typ == b"MHDR": ticks = struct.unpack(">I", body[8:12])[0] or 100
        elif typ == b"FRAM" and ln >= 10 and body[0] == 1: delay_ticks = struct.unpack(">I", body[ln - 4:ln])[0] or delay_ticks
        elif typ == b"IHDR": cur = [data[pos:pos + 12 + ln]]
        elif typ in (b"IDAT", b"PLTE", b"tRNS", b"gAMA", b"sRGB") and cur is not None: cur.append(data[pos:pos + 12 + ln])
        elif typ == b"IEND" and cur is not None:
            cur.append(data[pos:pos + 12 + ln]); frames.append(b"\x89PNG\r\n\x1a\n" + b"".join(cur))
        pos += 12 + ln
    base = r["out"][:-5]
    for i, f in enumerate(frames):
        im = Image.open(io.BytesIO(f)); im.load(); write_rgba(base + ".f%d.rgba" % i, im)
    delay = max(10, int(1000 * delay_ticks / ticks)); open(base + ".delay", "w").write(str(delay))
    im = Image.open(io.BytesIO(frames[0])); im.load(); write_rgba(r["out"], im)
    return {"ok": True, "w": im.width, "h": im.height, "frames": len(frames), "delay": delay}

def do_img(r):
    raw = open(r["src"], "rb").read()
    if raw[:8] == b"\x8aMNG\r\n\x1a\n": return do_mng(r, raw)
    im = Image.open(r["src"]); im.load()
    write_rgba(r["out"], im)
    return {"ok": True, "w": im.width, "h": im.height}

def do_measure(r):
    import math
    draw = ImageDraw.Draw(Image.new("RGBA", (1, 1)))
    layout = TextLayout(r, draw, r.get('width'))
    return {"ok": True, "width": int(math.ceil(layout.width - 1e-6)),
            "height": int(math.ceil(layout.height - 1e-6)),
            "lines": len(layout.lines), "ellipsized": layout.ellipsized}


def do_txt(r):
    W, H = max(1, int(r["w"])), max(1, int(r["h"]))
    im = Image.new("RGBA", (W, H), (0, 0, 0, 0)); draw = ImageDraw.Draw(im)
    pl, pr, pt, pb = (r.get("padL") or 0), (r.get("padR") or 0), (r.get("padT") or 0), (r.get("padB") or 0)
    inner = max(1, W - pl - pr)
    layout = TextLayout(r, draw, inner)
    align = r.get('align') or 'left'
    tokens = align.replace(',', ' ').split()
    vcenter = 'center-vertical' in tokens or align == 'center'
    hcenter = 'center-horizontal' in tokens or align == 'center'
    if tokens.count('center') >= 2:
        vcenter = hcenter = True
    elif tokens.count('center') == 1:
        if 'top' in tokens or 'bottom' in tokens: hcenter = True
        elif 'left' in tokens or 'right' in tokens: vcenter = True
    if vcenter: y = pt + int((H - pt - pb - layout.height) * 0.5)
    elif 'bottom' in align: y = H - pb - layout.height
    else: y = pt
    color = parse_color(r.get('color'))
    shadow = r.get('shadow')
    for index, line in enumerate(layout.lines):
        width = layout.widths[index]
        x = W - pr - width if 'right' in align else pl + int((inner - width) * 0.5) if hcenter else pl
        if y > H: break
        if y + layout.heights[index] >= 0:
            if shadow:
                layout.draw_line(draw, index, x + shadow.get('offsetX', 0), y + shadow.get('offsetY', 0),
                                 parse_color(shadow.get('color'), (0, 0, 0, 102)), override_color=True)
            layout.draw_line(draw, index, x, y, color)
        y += layout.heights[index]
    write_rgba(r['out'], im)
    import math
    return {"ok": True, "w": W, "h": H,
            "contentWidth": int(math.ceil(layout.width - 1e-6)),
            "contentHeight": int(math.ceil(layout.height - 1e-6)),
            "lines": len(layout.lines), "ellipsized": layout.ellipsized}

OPS = {"img": do_img, "txt": do_txt, "measure": do_measure}

def main():
    for line in sys.stdin:
        line = line.strip()
        if not line: continue
        try:
            import time as _t; _t0 = _t.time(); r = json.loads(line)
            res = OPS[r["op"]](r)
            _dt = (_t.time() - _t0) * 1000
            if _dt > 250: sys.stderr.write('[imgtext slow] op=%s %.0fms textlen=%d firstLine=%s w=%s\n' % (r.get('op'), _dt, len(r.get('text') or ''), r.get('firstLine'), r.get('w'))); sys.stderr.flush()
        except Exception as e:
            res = {"ok": False, "error": str(e)[:200]}
        sys.stdout.write(json.dumps(res) + "\n"); sys.stdout.flush()

def main_fifo(req, resp):
    fin = open(req, "r"); fout = open(resp, "w")
    for line in fin:
        line = line.strip()
        if not line: continue
        try:
            r = json.loads(line)
            res = OPS[r["op"]](r)
        except Exception as e:
            res = {"ok": False, "error": str(e)[:200]}
        fout.write(json.dumps(res) + "\n"); fout.flush()

if __name__ == "__main__":
    if len(sys.argv) >= 4 and sys.argv[1] == "--fifo": main_fifo(sys.argv[2], sys.argv[3])
    else: main()
