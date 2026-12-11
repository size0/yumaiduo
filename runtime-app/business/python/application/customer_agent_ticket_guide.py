"""Shop-owned optional ticket instructions; never admission-code evidence."""
import base64
import hashlib
import io
import re
import warnings

MAX_BYTES = 5 * 1024 * 1024


def _image(raw):
    from PIL import Image
    if not raw or len(raw) > MAX_BYTES:
        raise ValueError('取票说明图不能超过5MB')
    try:
        with warnings.catch_warnings():
            warnings.simplefilter('error', Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(raw)) as image:
                width, height = image.size
                if (image.format not in ('PNG', 'JPEG', 'WEBP') or getattr(image, 'n_frames', 1) != 1
                        or not 1 <= width <= 4096 or not 1 <= height <= 4096 or width * height > 12000000):
                    raise ValueError('IMAGE_DIMENSIONS_OR_FORMAT')
                image.verify()
    except Exception:
        raise ValueError('请使用有效的单张PNG、JPG或WEBP图片，边长不超过4096像素') from None


def normalize_asset(patch):
    if (not isinstance(patch, dict) or set(patch) != {'name', 'data'}
            or not isinstance(patch['name'], str) or not 1 <= len(patch['name'].strip()) <= 60
            or not isinstance(patch['data'], str) or len(patch['data']) > 7 * 1024 * 1024):
        raise ValueError('取票说明图参数无效')
    encoded = patch['data']
    if encoded.startswith('data:'):
        if not re.match(r'^data:image/(?:png|jpeg|webp);base64,', encoded):
            raise ValueError('取票说明图格式无效')
        encoded = encoded.split(',', 1)[1]
    try:
        raw = base64.b64decode(encoded, validate=True)
    except Exception:
        raise ValueError('取票说明图内容无效') from None
    _image(raw)
    from PIL import Image, ImageOps
    try:
        with Image.open(io.BytesIO(raw)) as source:
            image = ImageOps.exif_transpose(source).convert('RGBA' if 'A' in source.getbands() or 'transparency' in source.info else 'RGB')
            output = io.BytesIO()
            image.save(output, format='PNG')
            width, height = image.size
    except Exception:
        raise ValueError('取票说明图无法完整解码，请重新选择图片') from None
    raw = output.getvalue()
    if len(raw) > MAX_BYTES:
        raise ValueError('转换后的取票说明图不能超过5MB')
    data = base64.b64encode(raw).decode('ascii')
    return dict(version=1, name=patch['name'].strip(), kind='image/png', bytes=len(raw), width=width, height=height,
                sha256=hashlib.sha256(raw).hexdigest(), data_sha256=hashlib.sha256(data.encode()).hexdigest(), data=data)


def public_asset(asset):
    empty = dict(has_image=False, name='', kind='', bytes=0, width=0, height=0, sha256='')
    if not isinstance(asset, dict) or asset.get('version') != 1:
        return empty
    data = asset.get('data')
    if (not isinstance(data, str) or not data or not data.isascii() or len(data) > 7 * 1024 * 1024
            or not re.fullmatch(r'[a-f0-9]{64}', str(asset.get('sha256', '')))
            or hashlib.sha256(data.encode()).hexdigest() != asset.get('data_sha256')):
        return empty
    return dict(has_image=True, **{key: asset.get(key) for key in ('name', 'kind', 'bytes', 'width', 'height', 'sha256')})


def read_image(identity, args):
    from . import shop_scope
    from .customer_agent_settings import read_config
    snapshot = read_config(identity)
    expected = args.get('sha256') if isinstance(args, dict) else None
    asset = (shop_scope.read().get('ticket_image_asset') or {})
    metadata = public_asset(asset)
    if (not snapshot['values']['features']['ticket_image']['enabled'] or not metadata['has_image']
            or not expected or metadata['sha256'] != expected):
        raise ValueError('TICKET_GUIDE_DISABLED_OR_CHANGED')
    try:
        raw = base64.b64decode(asset['data'], validate=True)
    except Exception:
        raise ValueError('TICKET_GUIDE_ASSET_INVALID') from None
    _image(raw)
    if not raw.startswith(b'\x89PNG\r\n\x1a\n') or hashlib.sha256(raw).hexdigest() != expected:
        raise ValueError('TICKET_GUIDE_ASSET_CHANGED')
    return dict(png=asset['data'], sha256=expected)
