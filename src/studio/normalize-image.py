"""Normalize imported stills into oriented, sRGB RGBA PNG without animation loss."""
import io,json,sys,warnings
from PIL import Image,ImageOps,ImageCms
Image.MAX_IMAGE_PIXELS=40000000
warnings.simplefilter('error',Image.DecompressionBombWarning)
source,target=sys.argv[1:3]
with Image.open(source) as original:
 if original.format not in ('PNG','JPEG','WEBP'):raise ValueError('Use PNG, JPEG or WebP still images')
 if getattr(original,'n_frames',1)!=1:raise ValueError('Animated images must be imported as a video; no frames were discarded')
 if max(original.size)>16000:raise ValueError('Image dimensions must be at most 16000 pixels per edge')
 orientation=original.getexif().get(274,1)
 image=ImageOps.exif_transpose(original)
 alpha=image.convert('RGBA').getchannel('A')
 profile=original.info.get('icc_profile')
 if profile:
  color=image if image.mode in ('RGB','CMYK','LAB') else image.convert('RGB')
  color=ImageCms.profileToProfile(color,ImageCms.ImageCmsProfile(io.BytesIO(profile)),ImageCms.createProfile('sRGB'),outputMode='RGB')
 else:color=image.convert('RGB')
 color.putalpha(alpha)
 # Keep only the working-space declaration. EXIF orientation has been applied.
 color.info.clear()
 color.save(target,format='PNG',icc_profile=ImageCms.ImageCmsProfile(ImageCms.createProfile('sRGB')).tobytes())
 print(json.dumps({'width':color.width,'height':color.height,'sourceFormat':original.format,'colorNormalization':{'inputProfile':'embedded ICC' if profile else 'untagged; assumed sRGB','output':'sRGB','exifOrientationApplied':orientation}}))
