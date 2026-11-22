"""Render editable, real text geometry to a transparent plate; no inferred camera solve."""
import bpy,sys,json,math
from pathlib import Path
spec=json.loads(Path(sys.argv[sys.argv.index('--')+1]).read_text())
bpy.ops.wm.read_factory_settings(use_empty=True)
scene=bpy.context.scene;scene.render.engine='BLENDER_EEVEE';scene.render.resolution_x=spec.get('width',540);scene.render.resolution_y=spec.get('height',400);scene.render.resolution_percentage=100;scene.render.film_transparent=True
scene.render.image_settings.file_format='PNG';scene.render.image_settings.color_mode='RGBA';scene.render.image_settings.color_depth='8'
scene.view_settings.view_transform='Standard';scene.view_settings.look='None';scene.view_settings.exposure=0;scene.view_settings.gamma=1
world=bpy.data.worlds.new('Soft studio');world.use_nodes=True;world.node_tree.nodes['Background'].inputs['Color'].default_value=(.5,.5,.5,1);world.node_tree.nodes['Background'].inputs['Strength'].default_value=.2;scene.world=world
font=bpy.data.curves.new('Editable caption','FONT');font.body=spec['text'];font.font=bpy.data.fonts.load(spec['font']);font.align_x='CENTER';font.align_y='CENTER';font.size=1; font.space_character=spec.get('spacing',1.02);font.extrude=spec.get('extrude',.08);font.bevel_depth=spec.get('bevel',.008);font.bevel_resolution=2;font.resolution_u=8
obj=bpy.data.objects.new('Caption text',font);scene.collection.objects.link(obj);obj.rotation_euler=(math.radians(spec.get('pitch',5)),math.radians(spec.get('yaw',-15)),0);bpy.context.view_layer.update()
# Match a fixed studio frame; the consumer places this plate in video pixels.
scale=4.5/max(obj.dimensions.x,.1);obj.scale=(scale,scale,scale)
def material(name,color,roughness):
 h=color.lstrip('#');srgb=[int(h[i:i+2],16)/255 for i in (0,2,4)];rgb=[v/12.92 if v<=.04045 else ((v+.055)/1.055)**2.4 for v in srgb];m=bpy.data.materials.new(name);m.use_nodes=True;b=m.node_tree.nodes.get('Principled BSDF');b.inputs['Base Color'].default_value=(*rgb,1);b.inputs['Roughness'].default_value=roughness;return m
font.materials.append(material('Warm face',spec.get('color','#eee5d6'),.58))
camdata=bpy.data.cameras.new('Typography camera');cam=bpy.data.objects.new('Typography camera',camdata);scene.collection.objects.link(cam);cam.location=(0,0,8);cam.rotation_euler=(0,0,0);camdata.type='PERSP';camdata.lens=50;camdata.sensor_width=36;camdata.sensor_fit='HORIZONTAL';scene.camera=cam
for name,loc,energy,size in [('Key',(-3,4,6),400,5),('Fill',(4,-1,4),110,4)]:
 data=bpy.data.lights.new(name,'AREA');data.energy=energy;data.shape='DISK';data.size=size;light=bpy.data.objects.new(name,data);scene.collection.objects.link(light);light.location=loc;light.rotation_euler=((obj.location-light.location).to_track_quat('-Z','Y').to_euler())
scene.render.filepath=spec['output'];bpy.ops.wm.save_as_mainfile(filepath=spec['blend']);bpy.ops.render.render(write_still=True)
