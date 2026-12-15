// Synthetic card data in the shape Ink returns from /design.uucd_templates
// (build 8214), and tiny images with real headers. No real photo, card or id.
import type { TemplatesReply } from '../src/card-design.js';

/** A PNG header of the given size, as the data URL Ink's text render returns. */
export function png(width: number, height: number): string {
  const b = Buffer.alloc(33);
  Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(b);
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  return `data:image/png;base64,${b.toString('base64')}`;
}

/** A minimal JPEG: optional EXIF orientation, then a frame header. */
export function jpeg(width: number, height: number, orientation?: number, order: 'MM' | 'II' = 'MM'): Buffer {
  const parts: Uint8Array[] = [Buffer.from([0xff, 0xd8])];
  if (orientation !== undefined) {
    const tiff = Buffer.alloc(26);
    const be = order === 'MM';
    const u16 = (v: number, o: number) => (be ? tiff.writeUInt16BE(v, o) : tiff.writeUInt16LE(v, o));
    const u32 = (v: number, o: number) => (be ? tiff.writeUInt32BE(v, o) : tiff.writeUInt32LE(v, o));
    tiff.write(order, 0, 'latin1');
    u16(42, 2);
    u32(8, 4);
    u16(1, 8);
    u16(orientation === 0 ? 0x010f : 0x0112, 10); // 0: a directory without an orientation tag
    u16(3, 12);
    u32(1, 14);
    u16(orientation, 18);
    parts.push(segment(0xe1, Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff])));
  }
  const frame = Buffer.alloc(15);
  frame[0] = 8;
  frame.writeUInt16BE(height, 1);
  frame.writeUInt16BE(width, 3);
  parts.push(segment(0xc0, frame), Buffer.from([0xff, 0xd9]));
  return Buffer.concat(parts);
}

function segment(marker: number, body: Uint8Array): Uint8Array {
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([head, body]);
}

interface Options {
  landscape?: boolean;
  bareFront?: boolean;
  noMessageBox?: boolean;
  dropSide?: string;
  unsignable?: boolean;
}

export function templatesReply(o: Options = {}): TemplatesReply {
  const web = o.landscape ? { web_w: '663', web_h: '480' } : { web_w: '480', web_h: '663' };
  const [a, b] = o.landscape ? ['Inside Top', 'Inside Bottom'] : ['Inside Left', 'Inside Right'];
  const message = (id: string, caption: string, box = web) => ({
    id,
    caption,
    ...box,
    ...(o.noMessageBox
      ? {}
      : {
          text_objects: {
            text_object: [
              {
                id: '0', origin_x: '99', origin_y: '210', origin_w: '280.5', origin_h: '342.6', max_h: '342.6',
                w: '280.5', h: '342.6', x: '99', y: '210', _debug: 'x', align: 'LEFT', font: 'MuseoSlab-300.ttf',
                color: '000000', size: '23.4', leading: '5.2', txt: 'Default message', path_w: '280.5', path_h: '342.6',
              },
            ],
          },
        }),
    raster_objects: { raster_object: [{ id: '0', name: 'Gray', is_default: '1', file: 'gray-back' }, { id: '1', name: 'Gold', is_default: '0', file: 'gold-back' }] },
    asset_objects: {
      asset_object: [
        ...(o.unsignable ? [] : [{ id: '0', is_signature: '1', x: '99', y: '500', w: '235', h: '53.4', file: 'prompt.png', signed_url: 'https://prompt.test' }]),
        { id: '1', file: 'ornament.png' },
      ],
    },
  });
  const photo = (id: string) => ({ id, media_area_id: `9${id}`, x: '5', y: '5', w: '100', h: '100', rotate: '0', file: '' });
  const field = (id: string, y: string) => ({ id, x: '140', y, w: '200', h: '40', max_w: '200', txt: '', color: 'ffffff', align: 'CENTER' });
  const front = {
    id: '0',
    caption: 'Front',
    ...web,
    ...(o.bareFront
      ? {}
      : {
          raster_objects: { raster_object: [{ id: '0', name: 'Gray', is_default: '1', text_color: 'ffffff', subproduct_option_id: '2936' }, { id: '1', name: 'Gold', is_default: '0', text_color: 'e8c151', subproduct_option_id: '3868' }] },
          photo_objects: { photo_object: [photo('0'), { ...photo('1'), x: '350', y: '500', h: '150' }] },
          text_objects: { text_object: [{ ...field('0', '20'), txt_placeholder: 'NAME!' }, field('1', '300'), { ...field('2', '580'), txt: 'printed' }] },
        }),
  };
  const template = [
    front,
    message('1', 'Back', { web_w: '663', web_h: '480' }),
    message('2', 'Premium Back'),
    { id: '3', caption: a!, ...web, photo_objects: { photo_object: [{ ...photo('0'), media_area_id: undefined }] } },
    message('4', b!),
  ].filter((s) => s.caption !== o.dropSide);
  return {
    ucd_config: {
      design_id: 709410,
      auto_size_setting: [{ size: 22.5, leading: 5.22 }, { size: 12.25, leading: 1.9 }, { size: 7.842, leading: 0.003 }],
      support_template_types: [
        { template_type: 'classic', folded: 0, caption: ['Front', 'Back'] },
        { template_type: 'premium', folded: 0, caption: ['Front', 'Premium Back'] },
        { template_type: 'premium', folded: 1, caption: ['Front', a!, b!] },
      ],
    },
    ucd_data: { workspace_set: { workspace: { id: '0', caption: 'caption', template } } },
  } as TemplatesReply;
}
