'use strict';
/**
 * Crop rotation in soil (SRS CRM-009): a crop whose family has a rotation gap (crops.rotation_gap_days) should not
 * follow a crop of the same family in the same soil bed (or zone, when no beds are named) sooner than that gap after
 * the earlier crop was removed. Beds with a substrate that is not soil (slabs, NFT, benches) are not checked: the
 * substrate is replaced between crops. The result is advice (warnings), never a block.
 */
const pad = function (v) { return String(v).padStart(2, '0'); };
const ds = function (v) { if (!v) return null; if (v instanceof Date) return v.getFullYear() + '-' + pad(v.getMonth() + 1) + '-' + pad(v.getDate()); return String(v).slice(0, 10); };
const addDays = function (s, k) { const d = new Date(ds(s) + 'T00:00:00'); d.setDate(d.getDate() + k); return ds(d); };
const isSoil = function (substrate) { return !substrate || /soil|ground|earth|土/i.test(String(substrate)); };

/**
 * q(sql, params) -> rows. o: { crop_id, start_date, bed_ids?, zone_id?, exclude_batch_id? }.
 * Returns [{ type:'rotation', place, batch_no, crop, family, removed_on, allowed_from, message }].
 */
async function check(q, o) {
  const crop = (await q('SELECT id, name_en, family, rotation_gap_days FROM crops WHERE id=?', [o.crop_id]))[0];
  if (!crop || !crop.family || !Number(crop.rotation_gap_days)) return [];
  const gap = Number(crop.rotation_gap_days); const start = ds(o.start_date); const since = addDays(start, -gap);
  const ex = o.exclude_batch_id || 0;
  let rows = [];
  const bedIds = (o.bed_ids || []).filter(function (x) { return Number(x) > 0; });
  if (bedIds.length) {
    rows = await q('SELECT gb.code AS place, gb.substrate, b.batch_no, c.name_en AS crop, pr.planted_on AS started, pr.removed_on AS ended FROM planting_records pr JOIN growing_beds gb ON gb.id=pr.bed_id JOIN batches b ON b.id=pr.batch_id JOIN crops c ON c.id=b.crop_id WHERE pr.bed_id IN (' + bedIds.map(function () { return '?'; }).join(',') + ') AND c.family=? AND pr.batch_id<>? AND pr.planted_on <= ? AND (pr.removed_on IS NULL OR pr.removed_on > ?) ORDER BY pr.removed_on DESC',
      bedIds.concat([crop.family, ex, start, since]));
    rows = rows.filter(function (r) { return isSoil(r.substrate); });
  } else if (o.zone_id) {
    // Zone level (plans): soil beds of the zone, or the zone itself when it has no beds
    const beds = await q('SELECT id, substrate FROM growing_beds WHERE zone_id=?', [o.zone_id]);
    if (beds.length && !beds.some(function (b) { return isSoil(b.substrate); })) return [];
    rows = await q("SELECT CONCAT(g.code, '/', z.code) AS place, b.batch_no, c.name_en AS crop, b.start_date AS started, b.harvest_date AS ended FROM batches b JOIN crops c ON c.id=b.crop_id JOIN zones z ON z.id=b.zone_id JOIN greenhouses g ON g.id=z.greenhouse_id WHERE b.zone_id=? AND c.family=? AND b.id<>? AND b.start_date <= ? AND (b.harvest_date IS NULL OR b.harvest_date > ?) ORDER BY b.harvest_date DESC",
      [o.zone_id, crop.family, ex, start, since]);
  }
  const seen = {};
  return rows.filter(function (r) { if (seen[r.place]) return false; seen[r.place] = 1; return true; }).map(function (r) {
    const ended = ds(r.ended); const allowed = ended ? addDays(ended, gap) : null;
    return {
      type: 'rotation', place: r.place, batch_no: r.batch_no, crop: r.crop, family: crop.family, removed_on: ended, allowed_from: allowed,
      message: 'Rotation: ' + r.place + ' grew ' + r.crop + ' (' + crop.family + ', ' + r.batch_no + ') ' + (ended ? 'until ' + ended : 'and still does') + '; ' + crop.name_en + ' should wait ' + gap + ' days' + (allowed ? ', until ' + allowed : '')
    };
  });
}

module.exports = { check, isSoil, ds, addDays };
