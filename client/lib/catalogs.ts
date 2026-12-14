/** Database-held catalogues on the client: value lists (Settings -> Value Lists) and crop photos. */
import { useApi, authUrl } from './api';
import { useApp } from './app';

export type LookupRow = { id: number; list: string; code: string; name_en: string; name_zh: string | null; sort_order: number; is_active: boolean };

/** A value list: active options for forms and filters, and a label for any stored code (also deactivated ones). */
export function useLookup(list: 'crop_category' | 'expense_category') {
  const { lang } = useApp();
  const q = useApi<{ rows: LookupRow[] }>('/lookups?list=' + list);
  const rows = q.data ? q.data.rows : [];
  const name = (r: LookupRow) => (lang === 'zh' && r.name_zh ? r.name_zh : r.name_en);
  const label = (code: string) => { const r = rows.find((x) => x.code === code); return r ? name(r) : code; };
  const options = rows.filter((r) => r.is_active).map((r) => ({ value: r.code, label: name(r) }));
  return { rows, options, label, loading: q.loading, reload: q.reload };
}

/** Plant forms and growing systems the growth view can draw (the renderer's vocabulary, so fixed in code). */
export const PLANT_FORMS: [string, string, string][] = [
  ['grass', 'Grass / cereal (rice nursery)', '禾本（水稻育秧）'], ['seedling', 'Vegetable plug seedling', '蔬菜穴盘苗'], ['flower_seedling', 'Flower plug seedling', '花卉穴盘苗'],
  ['microgreen', 'Microgreens', '芽苗菜'], ['rosette', 'Leafy rosette (lettuce)', '叶菜莲座（生菜）'], ['strawberry', 'Strawberry', '草莓'], ['tomato', 'Tomato (trusses)', '番茄（花序）'],
  ['cucumber', 'Cucumber (vine)', '黄瓜（蔓生）'], ['melon', 'Melon (vine)', '甜瓜（蔓生）'], ['pepper', 'Pepper (bush)', '辣椒（灌丛）'], ['rose', 'Rose (cut flower)', '玫瑰（切花）'],
  ['chrysanthemum', 'Chrysanthemum (cut flower)', '菊花（切花）'], ['generic', 'Other / generic', '其他 / 通用']
];
export const GROWING_SYSTEMS: [string, string, string][] = [
  ['tray_bench', 'Trays on benches', '苗床穴盘'], ['nft', 'NFT channels', 'NFT 营养液膜槽'], ['trough', 'Elevated troughs', '高架栽培槽'],
  ['high_wire', 'High-wire on slabs', '高线吊蔓（岩棉条）'], ['slab', 'Substrate slabs', '基质条'], ['soil_bed', 'Soil beds', '土壤苗床']
];
export function formLabel(list: [string, string, string][], code: string, lang: string) { const r = list.find((x) => x[0] === code); return r ? (lang === 'zh' ? r[2] : r[1]) : code || '—'; }

/** The crop's photo (stored in the database); photoAt busts the browser cache after a new upload. */
export function cropPhotoUrl(cropId: number, photoAt: string | null | undefined) { return photoAt ? authUrl('/crops/' + cropId + '/photo?v=' + encodeURIComponent(String(photoAt))) : null; }
