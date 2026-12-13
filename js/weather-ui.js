// Weather requests belong to the settings snapshot that started them, never a later import or tab update.
import { autoWeather, geocode, fetchWeather, advice } from './weather.js';

export function createWeatherController({ getState, save, renderWeather, toast = () => {}, setBusy = () => {},
  setError = () => {}, getRevision = () => 0,
  services = { autoWeather, geocode, fetchWeather, advice } }) {
  let active = null, failed = null;
  function locationStamp() {
    const { place, coord } = getState().settings;
    return JSON.stringify([getRevision(), place, coord?.lat, coord?.lon]);
  }
  function invalidate() {
    active?.controller.abort();
    active = failed = null;
    setError('');
    setBusy(false);
  }
  function begin(kind) {
    active?.controller.abort();
    active = { kind, location: locationStamp(), controller: new AbortController() };
    failed = null;
    setError('');
    setBusy(true);
    return active;
  }
  const current = run => active === run && run.location === locationStamp() && !run.controller.signal.aborted;
  function finish(run) { if (active === run) { active = null; setBusy(false); } }
  async function request(kind, input) {
    if (active && (active.kind !== 'saved' || kind === 'saved')) return false;
    if (kind === 'city' && !input) { toast('请输入城市名称'); return false; }
    const run = begin(kind), options = { signal: run.controller.signal };
    // Keep the exact failed step in memory. A resolved place needs only a forecast on retry.
    let place = kind === 'saved' || kind === 'forecast' ? input : null;
    function fail(message) {
      if (!current(run)) return false;
      failed = { location: run.location, kind: place && kind !== 'saved' ? 'forecast' : kind, input: place || input };
      setError(message);
      if (kind !== 'saved') toast(message);
      return false;
    }
    try {
      let result;
      if (kind === 'auto') {
        result = await services.autoWeather({ ...getState().settings }, options);
        if (!current(run)) return false;
        if (!result.ok) {
          if (result.coord) place = { ...result.coord, name: result.place };
          return fail(result.message || '未能更新天气，请手动搜索城市');
        }
      } else {
        if (kind === 'city') place = await services.geocode(input, options);
        if (!current(run)) return false;
        if (!place) return fail('没有找到精确地点，请补充省份或国家');
        const weather = await services.fetchWeather(place.lat, place.lon, 5, options);
        result = { weather, place: place.name, coord: { lat: place.lat, lon: place.lon } };
      }
      if (!current(run)) return false;
      if (kind !== 'saved') {
        Object.assign(getState().settings, { place: result.place, coord: result.coord });
        if (!save()) return false;
      }
      renderWeather(result.weather, result.place, services.advice(result.weather, getState().settings));
      if (kind !== 'saved') toast('天气已更新');
      return true;
    } catch (error) {
      return error?.name === 'AbortError' ? false : fail(error?.message || '天气查询失败，可以稍后重试');
    } finally { finish(run); }
  }
  return {
    invalidate, locationStamp,
    city: value => request('city', String(value || '').trim()),
    locate: () => request('auto'),
    retry() {
      if (active || !failed || failed.location !== locationStamp()) return Promise.resolve(false);
      return request(failed.kind, failed.input);
    },
    refreshSaved() {
      const { place, coord } = getState().settings;
      return coord && place ? request('saved', { ...coord, name: place }) : Promise.resolve(false);
    }
  };
}
