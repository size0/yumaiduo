"""Rasterize our own restricted seat SVG using the already installed Pillow.

No browser, downloads, external fonts, SVG images or general SVG execution.
The exact geometry/text comes from the existing shared seat renderer.
"""
from functools import lru_cache
from io import BytesIO
from pathlib import Path
import math
import re
from xml.etree import ElementTree


@lru_cache(maxsize=1)
def font_path():
    for name in ('C:/Windows/Fonts/msyh.ttc',
                 '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',
                 '/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc'):
        if Path(name).is_file():return name
    raise ValueError('SEAT_PNG_CJK_FONT_UNAVAILABLE')


def render(svg):
    from PIL import Image,ImageDraw,ImageFont
    if not isinstance(svg,str) or len(svg)>1500000 or '<!' in svg:
        raise ValueError('SEAT_SVG_INVALID')
    tree=ElementTree.fromstring(svg)
    width,height=(math.ceil(float(tree.get(k,'0'))) for k in ('width','height'))
    if not 1<=width<=3000 or not 1<=height<=3000 or width*height>2200000:
        raise ValueError('SEAT_PNG_SIZE_LIMIT')
    scale=2;image=Image.new('RGB',(width*scale,height*scale),'#101a2a');draw=ImageDraw.Draw(image)
    @lru_cache(maxsize=100)
    def font(size):return ImageFont.truetype(font_path(),size=max(8,round(size*scale)))
    def numeric(value,percent=None):
        if str(value).endswith('%'):
            if percent is None:raise ValueError('SEAT_SVG_PERCENT_INVALID')
            return float(value[:-1])*percent/100
        result=float(value)
        if not math.isfinite(result) or abs(result)>10000:raise ValueError('SEAT_SVG_NUMBER_INVALID')
        return result
    def visit(node,dx=0,dy=0,inherited=None):
        tag=node.tag.rsplit('}',1)[-1]
        if tag not in {'svg','g','rect','text','path','title'}:raise ValueError('SEAT_SVG_ELEMENT_REJECTED')
        attrs={**(inherited or {}),**node.attrib}
        transform=node.get('transform')
        if transform:
            match=re.fullmatch(r'translate\(([-0-9.]+)[ ,]+([-0-9.]+)\)',transform)
            if not match:raise ValueError('SEAT_SVG_TRANSFORM_REJECTED')
            dx+=numeric(match[1]);dy+=numeric(match[2])
        x=numeric(node.get('x','0'))+dx;y=numeric(node.get('y','0'))+dy
        fill=attrs.get('fill');fill=None if fill in (None,'none') else fill
        stroke=attrs.get('stroke');stroke=None if stroke in (None,'none') else stroke
        line=max(1,round(numeric(attrs.get('stroke-width','1'))*scale))
        if tag=='rect':
            w=numeric(node.get('width','0'),width);h=numeric(node.get('height','0'),height)
            if w<0 or h<0:raise ValueError('SEAT_SVG_RECT_INVALID')
            # Pillow's older rounded_rectangle outline path can invert its
            # internal edge when subpixel bounds and radius are mixed. Quantize
            # to the output pixel grid before drawing the restricted SVG shape.
            bounds=tuple(round(v) for v in (x*scale,y*scale,(x+w)*scale,(y+h)*scale))
            radius=min(max(0,round(numeric(node.get('rx','0'))*scale)),
                       min(bounds[2]-bounds[0],bounds[3]-bounds[1])//2)
            draw.rounded_rectangle(bounds,radius=radius,fill=fill,outline=stroke,width=line)
        elif tag=='text':
            value=''.join(node.itertext());face=font(numeric(attrs.get('font-size','12')))
            anchor={'middle':'ms','end':'rs'}.get(attrs.get('text-anchor'),'ls')
            draw.text((x*scale,y*scale),value,font=face,fill=fill or '#ffffff',anchor=anchor,
                      stroke_width=0)
        elif tag=='path':
            match=re.fullmatch(r'M ([-0-9.]+) ([-0-9.]+) Q ([-0-9.]+) ([-0-9.]+) ([-0-9.]+) ([-0-9.]+)',node.get('d',''))
            if not match:raise ValueError('SEAT_SVG_PATH_REJECTED')
            ax,ay,bx,by,cx,cy=map(numeric,match.groups());points=[]
            for i in range(49):
                t=i/48;u=1-t;points.append(((u*u*ax+2*u*t*bx+t*t*cx+dx)*scale,(u*u*ay+2*u*t*by+t*t*cy+dy)*scale))
            draw.line(points,fill=stroke or '#ffcb89',width=line)
        if tag in ('svg','g'):
            inherited={k:v for k,v in attrs.items() if k in ('font-size','fill','stroke','stroke-width','text-anchor')}
            for child in node:visit(child,dx,dy,inherited)
    visit(tree)
    stream=BytesIO();image.save(stream,format='PNG',optimize=True)
    if stream.tell()>5*1024*1024:raise ValueError('SEAT_PNG_BYTE_LIMIT')
    return stream.getvalue(),width*scale,height*scale
