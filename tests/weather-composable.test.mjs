import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextTick, reactive, ref } from 'vue';
import { createWeatherState } from '../src/composables/useWeather.js';

const saved = () => ({ place: '上海', coord: { lat: 31, lon: 121 } });
const forecast = temp => ({ current: { temp, txt: '多云', icon: 'cloud' }, days: [{ date: '2026-10-12' }] });

function fixture(settings, services = {}) {
  const calls = [];
  const wb = { state: reactive({ settings }), replacementRevision: ref(0), save: () => true, showToast() {} };
  const weather = createWeatherState(wb, {
    async fetchWeather(lat, lon) { calls.push([lat, lon]); return forecast(lat); },
    async geocode(name) { return { name, lat: 30, lon: 120 }; },
    async autoWeather() { calls.push('GPS'); return { ok: false }; },
    advice: () => [],
    ...services
  });
  return { wb, weather, calls };
}

test('startup and local selection fetch once each; tab changes clear old data before refreshing', async () => {
  const { wb, weather, calls } = fixture(saved());
  await nextTick();
  const data = weather.weatherData;
  assert.equal(data.temp, '31°C');
  wb.state.settings = { ...saved(), offTime: '17:00' };
  await nextTick();
  assert.equal(data.loaded, true);
  assert.equal(await weather.searchCity('杭州'), true);
  await nextTick();
  assert.equal(data.place, '杭州');
  assert.equal(data.temp, '30°C');
  assert.deepEqual(calls, [[31, 121], [30, 120]]);
  wb.state.settings = { place: '杭州', coord: { lat: 29, lon: 119 } };
  await nextTick();
  assert.equal(data.temp, '29°C');
  assert.deepEqual(calls, [[31, 121], [30, 120], [29, 119]]);
  wb.state.settings = {};
  wb.replacementRevision.value++;
  await nextTick();
  assert.equal(data.loaded, false);
  assert.equal(data.place, '定位城市');
  assert.equal(data.temp, '—°C');
  assert.equal(data.updatedAt, '');
  assert.deepEqual(data.tips, []);
  assert.deepEqual(data.days, []);
  assert.equal(calls.length, 3);
});

test('equivalent tab updates keep manual queries; explicit replacement cancels them even when empty', async () => {
  const pending = Promise.withResolvers();
  let signal;
  const { wb, weather, calls } = fixture({}, {
    geocode(name, options) { signal = options.signal; return pending.promise; }
  });
  const query = weather.searchCity('杭州');
  wb.state.settings = { offTime: '17:00' };
  await nextTick();
  assert.equal(signal.aborted, false);
  assert.equal(weather.busy.value, true);
  wb.state.settings = {};
  wb.replacementRevision.value++;
  await nextTick();
  assert.equal(signal.aborted, true);
  assert.equal(weather.busy.value, false);
  pending.resolve({ name: '杭州', lat: 30, lon: 120 });
  assert.equal(await query, false);
  assert.deepEqual(calls, []);
});

test('importing equivalent coordinates invalidates retry without fetching the same weather twice', async () => {
  const { wb, weather, calls } = fixture(saved(), { geocode: async () => null });
  await nextTick();
  await weather.searchCity('南京');
  assert.ok(weather.error.value);
  wb.state.settings = { ...saved(), place: '上海市' };
  wb.replacementRevision.value++;
  await nextTick();
  assert.equal(weather.weatherData.loaded, true);
  assert.equal(weather.weatherData.place, '上海市');
  assert.equal(weather.weatherData.temp, '31°C');
  assert.equal(weather.error.value, '');
  assert.equal(await weather.retry(), false);
  assert.deepEqual(calls, [[31, 121]]);
});

test('an import clears retry and stale UI; the prior request cannot overwrite it', async () => {
  const pending = Promise.withResolvers();
  const { wb, weather } = fixture(saved(), {
    async geocode() { throw new Error('查询失败'); },
    fetchWeather(lat) { return lat === 31 ? Promise.resolve(forecast(lat)) : pending.promise; }
  });
  await nextTick();
  await weather.searchCity('北京');
  assert.equal(weather.error.value, '查询失败');
  wb.state.settings = { place: '杭州', coord: { lat: 30, lon: 120 } };
  wb.replacementRevision.value++;
  await nextTick();
  assert.equal(weather.error.value, '');
  assert.equal(weather.weatherData.loaded, false);
  assert.equal(weather.weatherData.place, '杭州');
  assert.equal(weather.weatherData.temp, '—°C');
  wb.state.settings = {};
  await nextTick();
  pending.resolve(forecast(30));
  await nextTick();
  assert.equal(weather.weatherData.loaded, false);
  assert.equal(weather.weatherData.place, '定位城市');
  assert.equal(await weather.retry(), false);
});
