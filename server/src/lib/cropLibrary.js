'use strict';
/**
 * Built-in reference library of greenhouse crops (SRS CRM-001/002): vegetables, fruits, herbs, cut flowers,
 * ornamentals and specialty crops with their family and typical greenhouse ranges. The values are general starting
 * points from horticultural practice, not recommendations for a site: an imported crop says so in its notes and
 * should be checked by a local agronomist before its ranges drive climate or fertigation.
 *
 * Row: [key, English, Chinese, category, family, tMin, tMax, rhMin, rhMax, ecMin, ecMax, cycleMin, cycleMax, plant_form, growing_system]
 */
const ROWS = [
  ['tomato', 'Tomato', '番茄', 'vegetables', 'Solanaceae', 16, 27, 60, 80, 2.5, 4.0, 120, 300, 'tomato', 'high_wire'],
  ['cherry_tomato', 'Cherry tomato', '樱桃番茄', 'vegetables', 'Solanaceae', 16, 27, 60, 80, 2.8, 4.5, 120, 300, 'tomato', 'high_wire'],
  ['sweet_pepper', 'Sweet pepper', '甜椒', 'vegetables', 'Solanaceae', 18, 28, 60, 80, 2.0, 3.0, 150, 300, 'pepper', 'slab'],
  ['hot_pepper', 'Hot pepper', '辣椒', 'vegetables', 'Solanaceae', 18, 30, 60, 75, 2.0, 3.0, 120, 240, 'pepper', 'slab'],
  ['eggplant', 'Eggplant', '茄子', 'vegetables', 'Solanaceae', 20, 30, 60, 75, 2.0, 3.0, 120, 250, 'generic', 'slab'],
  ['cucumber', 'Cucumber', '黄瓜', 'vegetables', 'Cucurbitaceae', 18, 28, 70, 85, 1.8, 2.8, 70, 120, 'cucumber', 'high_wire'],
  ['zucchini', 'Zucchini', '西葫芦', 'vegetables', 'Cucurbitaceae', 18, 27, 65, 80, 1.8, 2.5, 60, 90, 'generic', 'soil_bed'],
  ['butterhead_lettuce', 'Butterhead lettuce', '奶油生菜', 'vegetables', 'Asteraceae', 12, 22, 60, 75, 0.8, 1.5, 35, 60, 'rosette', 'nft'],
  ['romaine_lettuce', 'Romaine lettuce', '罗马生菜', 'vegetables', 'Asteraceae', 12, 22, 60, 75, 0.8, 1.6, 45, 65, 'rosette', 'nft'],
  ['spinach', 'Spinach', '菠菜', 'vegetables', 'Amaranthaceae', 10, 20, 60, 75, 1.6, 2.2, 35, 50, 'rosette', 'nft'],
  ['kale', 'Kale', '羽衣甘蓝', 'vegetables', 'Brassicaceae', 12, 22, 60, 75, 1.6, 2.5, 50, 75, 'rosette', 'soil_bed'],
  ['pak_choi', 'Pak choi', '小白菜', 'vegetables', 'Brassicaceae', 15, 22, 60, 75, 1.5, 2.0, 30, 45, 'rosette', 'nft'],
  ['chinese_cabbage', 'Chinese cabbage', '大白菜', 'vegetables', 'Brassicaceae', 15, 22, 60, 75, 1.5, 2.2, 60, 80, 'rosette', 'soil_bed'],
  ['broccoli', 'Broccoli', '西兰花', 'vegetables', 'Brassicaceae', 15, 22, 60, 75, 2.8, 3.5, 70, 100, 'generic', 'soil_bed'],
  ['celery', 'Celery', '芹菜', 'vegetables', 'Apiaceae', 15, 22, 65, 80, 1.8, 2.4, 90, 120, 'generic', 'soil_bed'],
  ['green_bean', 'Green bean', '四季豆', 'vegetables', 'Fabaceae', 18, 27, 60, 75, 2.0, 3.5, 55, 70, 'generic', 'soil_bed'],
  ['snow_pea', 'Snow pea', '荷兰豆', 'vegetables', 'Fabaceae', 13, 20, 60, 75, 0.8, 1.8, 60, 80, 'generic', 'soil_bed'],
  ['radish', 'Radish', '萝卜', 'vegetables', 'Brassicaceae', 12, 20, 60, 75, 1.6, 2.2, 25, 35, 'rosette', 'soil_bed'],
  ['water_spinach', 'Water spinach', '空心菜', 'vegetables', 'Convolvulaceae', 22, 32, 70, 85, 1.5, 2.0, 25, 40, 'rosette', 'nft'],
  ['okra', 'Okra', '秋葵', 'vegetables', 'Malvaceae', 22, 32, 60, 75, 2.0, 2.4, 60, 90, 'generic', 'soil_bed'],
  ['strawberry', 'Strawberry', '草莓', 'fruits', 'Rosaceae', 15, 25, 60, 75, 1.0, 1.8, 90, 180, 'strawberry', 'trough'],
  ['melon', 'Melon', '甜瓜', 'fruits', 'Cucurbitaceae', 20, 30, 60, 75, 2.0, 2.8, 90, 120, 'melon', 'high_wire'],
  ['watermelon', 'Watermelon', '西瓜', 'fruits', 'Cucurbitaceae', 21, 30, 60, 75, 1.8, 2.5, 90, 120, 'melon', 'soil_bed'],
  ['basil', 'Basil', '罗勒', 'herbs', 'Lamiaceae', 20, 28, 55, 70, 1.0, 1.6, 35, 60, 'generic', 'nft'],
  ['mint', 'Mint', '薄荷', 'herbs', 'Lamiaceae', 15, 25, 55, 75, 2.0, 2.4, 60, 90, 'generic', 'trough'],
  ['coriander', 'Coriander', '香菜', 'herbs', 'Apiaceae', 15, 24, 55, 70, 1.2, 1.8, 35, 50, 'generic', 'nft'],
  ['parsley', 'Parsley', '欧芹', 'herbs', 'Apiaceae', 15, 24, 55, 70, 0.8, 1.8, 60, 90, 'generic', 'trough'],
  ['chives', 'Chives', '细香葱', 'herbs', 'Amaryllidaceae', 15, 24, 55, 70, 1.8, 2.4, 60, 90, 'grass', 'trough'],
  ['dill', 'Dill', '莳萝', 'herbs', 'Apiaceae', 15, 25, 55, 70, 1.0, 1.6, 40, 60, 'generic', 'nft'],
  ['thyme', 'Thyme', '百里香', 'herbs', 'Lamiaceae', 15, 25, 50, 65, 0.8, 1.6, 70, 100, 'generic', 'trough'],
  ['cut_rose', 'Rose (cut flower)', '月季（切花）', 'flowers', 'Rosaceae', 17, 25, 60, 80, 1.5, 2.0, 60, 90, 'rose', 'soil_bed'],
  ['spray_chrysanthemum', 'Spray chrysanthemum', '多头菊', 'flowers', 'Asteraceae', 16, 24, 60, 80, 1.8, 2.5, 90, 120, 'chrysanthemum', 'soil_bed'],
  ['carnation', 'Carnation', '康乃馨', 'flowers', 'Caryophyllaceae', 12, 22, 60, 75, 1.5, 2.0, 120, 180, 'generic', 'soil_bed'],
  ['gerbera', 'Gerbera', '非洲菊', 'flowers', 'Asteraceae', 18, 25, 60, 80, 1.5, 2.0, 90, 120, 'generic', 'slab'],
  ['lisianthus', 'Lisianthus', '洋桔梗', 'flowers', 'Gentianaceae', 15, 25, 60, 75, 1.5, 2.2, 100, 150, 'generic', 'soil_bed'],
  ['tulip_forcing', 'Tulip (forcing)', '郁金香（促成）', 'flowers', 'Liliaceae', 15, 20, 70, 85, 1.0, 1.5, 20, 30, 'generic', 'tray_bench'],
  ['oriental_lily', 'Lily (Oriental)', '东方百合', 'flowers', 'Liliaceae', 12, 20, 70, 85, 1.0, 1.5, 70, 120, 'generic', 'soil_bed'],
  ['cut_sunflower', 'Sunflower (cut)', '向日葵（切花）', 'flowers', 'Asteraceae', 18, 28, 55, 70, 1.5, 2.0, 50, 70, 'generic', 'soil_bed'],
  ['poinsettia', 'Poinsettia', '一品红', 'ornamentals', 'Euphorbiaceae', 18, 26, 60, 75, 1.5, 2.0, 90, 120, 'generic', 'tray_bench'],
  ['phalaenopsis', 'Phalaenopsis orchid', '蝴蝶兰', 'ornamentals', 'Orchidaceae', 18, 28, 60, 80, 0.5, 1.0, 365, 540, 'generic', 'tray_bench'],
  ['begonia', 'Begonia', '秋海棠', 'ornamentals', 'Begoniaceae', 16, 24, 60, 75, 1.0, 1.5, 90, 120, 'generic', 'tray_bench'],
  ['petunia', 'Petunia (bedding)', '矮牵牛', 'ornamentals', 'Solanaceae', 15, 24, 55, 70, 1.2, 1.8, 50, 70, 'flower_seedling', 'tray_bench'],
  ['cyclamen', 'Cyclamen', '仙客来', 'ornamentals', 'Primulaceae', 12, 20, 60, 75, 1.0, 1.5, 180, 240, 'generic', 'tray_bench'],
  ['anthurium', 'Anthurium', '红掌', 'ornamentals', 'Araceae', 18, 28, 70, 85, 1.0, 1.5, 365, 540, 'generic', 'tray_bench'],
  ['microgreens', 'Microgreens (brassica mix)', '芽苗菜（十字花科）', 'specialty', 'Brassicaceae', 18, 24, 50, 70, 0.5, 1.0, 7, 14, 'microgreen', 'tray_bench'],
  ['wheatgrass', 'Wheatgrass', '小麦草', 'specialty', 'Poaceae', 18, 24, 50, 70, 0.3, 0.8, 7, 12, 'grass', 'tray_bench'],
  ['nasturtium', 'Nasturtium (edible flower)', '旱金莲（食用花）', 'specialty', 'Tropaeolaceae', 15, 24, 55, 70, 1.0, 1.5, 50, 70, 'generic', 'trough'],
  ['stevia', 'Stevia', '甜叶菊', 'specialty', 'Asteraceae', 20, 30, 60, 75, 1.0, 1.6, 90, 120, 'generic', 'soil_bed']
];

const LIBRARY = ROWS.map(function (r) {
  return { key: r[0], name_en: r[1], name_zh: r[2], category: r[3], family: r[4], temp_min: r[5], temp_max: r[6], hum_min: r[7], hum_max: r[8], ec_min: r[9], ec_max: r[10], cycle_days_min: r[11], cycle_days_max: r[12], plant_form: r[13], growing_system: r[14] };
});

module.exports = { LIBRARY };
