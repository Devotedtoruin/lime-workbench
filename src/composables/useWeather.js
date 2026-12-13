// 天气响应式状态与控制层
import { reactive, ref, watch } from 'vue';
import { createWeatherController } from '../../js/weather-ui.js';
import { asset } from '../lib/assets.js';
import { useWorkbench } from './useWorkbench.js';

let singleton = null;

export function useWeather() {
  return singleton ??= createWeatherState(useWorkbench());
}

export function createWeatherState(wb, services) {
  const busy = ref(false);
  const error = ref('');
  const emptyWeather = () => ({
    loaded: false,
    place: wb.state.settings.place || '定位城市',
    icon: asset('assets/icons/cloud-sun.svg'),
    summary: '天气',
    temp: '—°C',
    detail: '定位或搜索城市查看天气',
    updatedAt: '',
    tips: [],
    days: []
  });
  const weatherData = reactive(emptyWeather());
  let rendered = null;

  function fmt(v, suffix = '') {
    return Number.isFinite(v) ? `${Math.round(v)}${suffix}` : '—';
  }

  const controller = createWeatherController({
    services,
    getState: () => wb.state,
    getRevision: () => wb.replacementRevision?.value,
    save: () => wb.save(),
    toast: msg => wb.showToast(msg),
    setError: msg => { error.value = msg; },
    setBusy: v => { busy.value = v; },
    renderWeather(w, place, tips) {
      const cur = w.current || {};
      rendered = { stamp: controller.locationStamp(), ...wb.state.settings.coord };
      weatherData.loaded = true;
      weatherData.place = place || wb.state.settings.place || '未知城市';
      weatherData.icon = asset(`assets/img/${cur.icon || 'sun'}.png`);
      weatherData.summary = cur.txt || '晴';
      weatherData.temp = fmt(cur.temp, '°C');
      weatherData.detail = `体感 ${fmt(cur.feels, '°')} · 湿度 ${fmt(cur.humidity, '%')} · 风速 ${fmt(cur.wind, ' km/h')}`;
      weatherData.updatedAt = `更新于 ${new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}`;
      weatherData.tips = Array.isArray(tips) && tips.length
        ? tips
        : [{ icon: 'sun', text: '今天天气平稳，适合按计划推进工作。' }];
      weatherData.days = (w.days || []).slice(0, 5).map((d, idx) => ({
        date: d.date,
        label: idx === 0 ? '今天' : new Date(d.date).toLocaleDateString('zh-CN', { weekday: 'short' }),
        icon: asset(`assets/img/${d.icon || 'cloud'}.png`),
        txt: d.txt || '未知',
        min: fmt(d.min),
        max: fmt(d.max),
        pop: d.pop == null ? '—' : `降水 ${Math.round(d.pop)}%`
      }));
    }
  });

  // Only the saved location (or an explicit import/reset) matters, not unrelated tab writes.
  // Vue batches place + coord changes. A successful local save has already rendered this stamp.
  watch(controller.locationStamp, stamp => {
    if (stamp === rendered?.stamp) return;
    controller.invalidate();
    const { place, coord } = wb.state.settings;
    if (rendered && place && coord && rendered.lat === coord.lat && rendered.lon === coord.lon) {
      // An import or rename may invalidate a search without making the forecast obsolete.
      rendered.stamp = stamp;
      weatherData.place = place;
      return;
    }
    rendered = null;
    Object.assign(weatherData, emptyWeather());
    controller.refreshSaved();
  }, { immediate: true });

  return {
    busy,
    error,
    weatherData,
    locate: () => controller.locate(),
    searchCity: name => controller.city(name),
    retry: controller.retry
  };
}
