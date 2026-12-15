const byId = id => document.getElementById(id);
const reportConfig = document.querySelector('meta[name="reports-api"]');
const remoteReportsApi = reportConfig?.dataset.origin === location.origin ? reportConfig.content : '';
const reportsApi = remoteReportsApi || 'api/reports';
const reportTimeoutMs = 10000;
const center = [45.043, 41.958];
const map = L.map('map', { zoomControl: false, preferCanvas: true, zoomSnap: 0.25 }).setView(center, 12);
L.control.zoom({ position: 'topright', zoomInTitle: 'Приблизить', zoomOutTitle: 'Отдалить' }).addTo(map);
L.control.scale({ position: 'bottomright', imperial: false }).addTo(map);
map.attributionControl.setPrefix(false);
map.attributionControl.addAttribution('<a href="https://www.openstreetmap.org/copyright">© OpenStreetMap</a>');

for (const [pane, z] of Object.entries({ base: 250, network: 320, theme: 410, reports: 450, draft: 460 })) {
  map.createPane(pane).style.zIndex = z;
}

const city = L.layerGroup().addTo(map);
const theme = L.layerGroup().addTo(map);
const network = L.layerGroup();
const community = L.layerGroup().addTo(map);
const attractionLabels = L.layerGroup();
const palette = {
  condition: {
    'Разрушенное': '#b5223e', 'Неудовлетворительное': '#d48b00',
    'Благоприятное': '#238654', 'Состояние не оценено': '#657581',
  },
  load: { 'Низкая': '#a5c8cb', 'Средняя': '#609fac', 'Высокая': '#33768d', 'Наибольшая': '#17445d' },
  priority: { 'Обследовать зону высокой нагрузки': '#6585a8', 'Локальная проверка дефекта': '#d88b22', 'Первоочередная проверка дефекта': '#b23b56' },
};
const descriptions = {
  condition: 'Некоторые линии показывают примерный участок ремонта. Подробности есть в карточке.',
  load: 'Индекс от 0 до 100 позволяет сравнить пешеходную нагрузку в квадратах 500 × 500 м.',
  priority: 'Приоритет зависит от известных дефектов и расчётной нагрузки.',
};
const reportColor = '#7440a4';
let mode = 'condition';
let data;
let reportCount = null;
let picking = false;
let picked;

async function getJSON(url, options) {
  const response = await fetch(url, options);
  if (!response.ok) {
    const error = new Error('Не удалось получить данные.');
    error.status = response.status;
    throw error;
  }
  return response.json();
}

function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  if (className) element.className = className;
  return element;
}

function linkList(container, links = []) {
  links.forEach((url, index) => {
    if (!/^https?:\/\//i.test(url)) return;
    const link = node('a', links.length === 1 ? 'Источник' : `Источник ${index + 1}`);
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    const paragraph = node('p');
    paragraph.append(link);
    container.append(paragraph);
  });
}

function card(title, lines, links) {
  const element = node('div');
  element.append(node('h3', title));
  for (const text of lines.filter(Boolean)) element.append(node('p', text));
  linkList(element, links);
  return element;
}

function observationCard(p) {
  const mappedSmoothness = p.basis === 'Тег smoothness в OpenStreetMap';
  const precision = mappedSmoothness ? '' : p.precision?.replace(/ по OpenStreetMap(?=\.)/, '');
  const details = [
    p.condition,
    mappedSmoothness ? 'По картографической оценке покрытие очень ровное.' : p.note,
    precision,
    p.date || 'Дата оценки не указана',
    p.length ? `Длина нанесённого участка: ${p.length.toLocaleString('ru-RU')} м` : '',
    p.basis && !mappedSmoothness ? `Основание оценки: ${p.basis}` : '',
  ];
  return card(p.title, details, p.links);
}

function drawBase(base) {
  const styles = {
    boundary: { color: '#7c93a2', weight: 1.3, dashArray: '5 5', fill: false },
    parks: { stroke: false, fillColor: '#c4d6c6', fillOpacity: 0.8 },
    water: { stroke: false, fillColor: '#a8c9dd', fillOpacity: 0.9 },
    roads: feature => {
      const major = ['trunk', 'primary', 'secondary'].includes(feature.properties.kind);
      return { color: major ? '#b5c3cc' : '#fbfcfc', weight: major ? 2.4 : 1.25, opacity: 0.96 };
    },
    rail: { color: '#7d8d9c', weight: 1, dashArray: '3 4', opacity: .8 },
  };
  for (const name of ['parks', 'water', 'roads', 'rail', 'boundary']) {
    L.geoJSON(base[name], { pane: 'base', interactive: false, style: styles[name] }).addTo(city);
  }
  L.marker([45.061, 41.975], { interactive: false, opacity: 0, icon: L.divIcon({ className: '' }) })
    .bindTooltip('Ставрополь', { permanent: true, direction: 'center', className: 'place-label' }).addTo(city);
  const namedRoads = new Map();
  for (const road of base.roads.features) {
    const { name, kind } = road.properties;
    if (!name || !['primary', 'secondary', 'tertiary'].includes(kind)) continue;
    const coordinates = road.geometry.coordinates.map(([lon, lat]) => L.latLng(lat, lon));
    const length = coordinates.slice(1).reduce((sum, point, i) => sum + point.distanceTo(coordinates[i]), 0);
    if (length > (namedRoads.get(name)?.length || 0)) {
      namedRoads.set(name, { length, position: coordinates[Math.floor(coordinates.length / 2)] });
    }
  }
  const streetLabels = L.layerGroup(
    [...namedRoads].map(([name, { position }]) =>
      L.marker(position, { interactive: false, opacity: 0, icon: L.divIcon({ className: '' }) })
        .bindTooltip(node('span', name), { permanent: true, direction: 'center', className: 'place-label street-label' })
    )
  );
  const showStreetLabels = () => {
    if (map.getZoom() >= 14) streetLabels.addTo(map);
    else streetLabels.remove();
  };
  map.on('zoomend', showStreetLabels);
  home();
  showStreetLabels();
}

function home() {
  map.fitBounds([[44.989, 41.873], [45.086, 42.042]], { padding: [20, 20], maxZoom: 13 });
}

function attractionLabel(title) {
  const shortTitles = {
    'Площадь Ленина и Александровская площадь': 'Пл. Ленина',
    'Проспект Октябрьской Революции и Центральный парк': 'Центральный парк',
  };
  return shortTitles[title] || title.replace(/^Торговый центр /, 'ТЦ ');
}

function placeAttractionLabels() {
  if (!map.hasLayer(attractionLabels)) return;
  const labels = attractionLabels.getLayers();
  const size = map.getSize();
  const origin = map.getContainer().getBoundingClientRect();
  const occupied = [...document.querySelectorAll('.map-label, .map-key, .map-tools, .leaflet-control-zoom, .mobile-layers')]
    .map(element => element.getBoundingClientRect())
    .filter(rect => rect.width)
    .map(rect => [rect.left - origin.left, rect.top - origin.top, rect.right - origin.left, rect.bottom - origin.top]);
  const points = labels.map(layer => map.latLngToContainerPoint(layer.getLatLng()));
  occupied.push(...points.map(({ x, y }) => [x - 6, y - 6, x + 6, y + 6]));

  labels.forEach((layer, index) => {
    const text = layer.getElement().firstElementChild;
    const { x, y } = points[index];
    const w = text.offsetWidth;
    const h = text.offsetHeight;
    const offsets = [8, 15].flatMap(gap => [
      [gap, -h / 2], [-w - gap, -h / 2], [-w / 2, -h - gap], [-w / 2, gap],
      [gap, -h - gap], [-w - gap, -h - gap], [gap, gap], [-w - gap, gap],
    ]);
    const position = offsets.find(([dx, dy]) => {
      const left = x + dx, top = y + dy;
      const right = left + w, bottom = top + h;
      return left >= 4 && top >= 4 && right <= size.x - 4 && bottom <= size.y - 20 &&
        !occupied.some(([l, t, r, b]) => left < r + 2 && right > l - 2 && top < b + 2 && bottom > t - 2);
    });
    text.style.visibility = position ? 'visible' : 'hidden';
    if (!position) return;
    const [dx, dy] = position;
    text.style.transform = `translate(${dx}px, ${dy}px)`;
    occupied.push([x + dx, y + dy, x + dx + w, y + dy + h]);
  });
}

map.on('moveend resize', placeAttractionLabels);
document.fonts.ready.then(placeAttractionLabels);

function drawTheme() {
  byId('mode-note').textContent = descriptions[mode];
  const legend = byId('legend');
  legend.replaceChildren(node('strong', {
    condition: 'Состояние покрытия', load: 'Пешеходная нагрузка', priority: 'Приоритет осмотра',
  }[mode]));
  const entries = Object.entries(palette[mode]);
  if (mode === 'load') entries.push(['Места притяжения', '#333d57']);
  if (reportCount !== null && byId('community').checked) entries.push(['Сообщения жителей', reportColor]);
  for (const [label, color] of entries) {
    const row = node('div');
    const swatch = node('i', '', color === reportColor ? 'swatch report' : 'swatch');
    swatch.style.backgroundColor = color;
    row.append(swatch, node('span', label));
    legend.append(row);
  }
  if (!data) return;

  theme.clearLayers();
  attractionLabels.clearLayers();
  attractionLabels.remove();
  if (mode === 'condition') {
    L.geoJSON(data.observations, {
      pane: 'theme',
      style: f => ({ color: palette.condition[f.properties.condition] || '#657581', weight: 5, opacity: .92 }),
      pointToLayer: (f, latlng) => L.circleMarker(latlng, {
        pane: 'theme', radius: 7, color: '#fff', weight: 2,
        fillColor: palette.condition[f.properties.condition] || '#657581', fillOpacity: 1,
      }),
      onEachFeature: (f, layer) => layer.bindPopup(() => observationCard(f.properties)),
    }).addTo(theme);
    return;
  }

  L.geoJSON(data.cells, {
    pane: 'theme',
    filter: f => mode === 'load' ? f.properties.index != null : f.properties.priorityCode > 0,
    style: f => {
      const color = palette[mode][f.properties[mode]];
      return { color, weight: 1, fillOpacity: .62, opacity: .8 };
    },
    onEachFeature: (f, layer) => {
      const p = f.properties;
      layer.bindPopup(() => card(`Ячейка ${p.id}`, [
        p.index == null ? 'Нагрузка вне расчёта' : `Нагрузка: ${p.load.toLowerCase()} · ${p.index} из 100`,
        p.condition, p.priority, p.reason,
      ]));
    },
  }).addTo(theme);
  if (mode === 'load') {
    L.geoJSON(data.attractions, {
      pointToLayer: (_, latlng) => L.circleMarker(latlng, {
        pane: 'theme', radius: 4, color: 'white', weight: 1, fillColor: '#333d57', fillOpacity: 1,
      }),
      onEachFeature: (f, layer) => {
        const { title, category, links } = f.properties;
        layer.bindPopup(() => card(title, [category], links));
        L.marker(layer.getLatLng(), {
          pane: 'tooltipPane', interactive: false, keyboard: false,
          icon: L.divIcon({
            className: 'attraction-anchor', iconSize: [0, 0],
            html: node('span', attractionLabel(title), 'attraction-label'),
          }),
        }).addTo(attractionLabels);
      },
    }).addTo(theme);
    attractionLabels.addTo(map);
    placeAttractionLabels();
  }
}

function updateNumbers() {
  const observations = data?.observations.features.length ?? '—';
  const priorities = data?.cells.features.filter(f => f.properties.priorityCode > 0).length ?? '—';
  const rows = [[observations, 'Наблюдения'], [priorities, 'Зоны осмотра']];
  if (reportCount !== null) rows.push([reportCount, 'Сообщения жителей']);
  byId('numbers').replaceChildren(...rows.map(([value, label]) => {
    const block = node('div');
    block.append(node('strong', String(value)), node('span', label));
    return block;
  }));
}

async function loadReports() {
  const reports = await getJSON(reportsApi, { signal: AbortSignal.timeout(reportTimeoutMs) });
  community.clearLayers();
  for (const p of reports) {
    L.circleMarker([p.lat, p.lon], {
      pane: 'reports', radius: 7, color: '#fff', weight: 2, fillColor: reportColor, fillOpacity: 1,
    }).bindPopup(() => card(p.kind, [
      'Сообщение жителя · место нанесено автором', p.description,
      new Date(p.created).toLocaleDateString('ru-RU'),
    ])).addTo(community);
  }
  reportCount = reports.length;
  updateNumbers();
}

function notice(text, allowCancel = false) {
  byId('notice-text').textContent = text;
  byId('map-notice').hidden = !text;
  byId('cancel-pick').hidden = !allowCancel;
}

const reportDialog = byId('report-dialog');
const reportForm = byId('report-form');
const marker = L.circleMarker([0, 0], {
  pane: 'draft', interactive: false, radius: 8, color: 'white', weight: 2,
  fillColor: reportColor, fillOpacity: 1,
});

function setPicking(value) {
  picking = value;
  map.getContainer().classList.toggle('picking', value);
  notice(value ? 'Отметьте на карте, где повреждён тротуар.' : '', value);
}

byId('report-button').addEventListener('click', () => {
  if (picking) {
    setPicking(false);
    return;
  }
  map.closePopup();
  map.getContainer().scrollIntoView({ block: 'nearest' });
  map.getContainer().focus({ preventScroll: true });
  setPicking(true);
});
byId('cancel-pick').addEventListener('click', () => setPicking(false));
map.on('click', event => {
  if (!picking) return;
  picked = event.latlng;
  const { lat, lng } = picked;
  if (lat < 44.9488 || lat > 45.1201 || lng < 41.6957 || lng > 42.1467) {
    notice('Выберите место ближе к Ставрополю.', true);
    return;
  }
  map.closePopup();
  setPicking(false);
  marker.setLatLng(picked).addTo(map);
  byId('coordinates').textContent = `Место: ${lat.toFixed(5)}, ${lng.toFixed(5)}`;
  byId('form-error').textContent = '';
  reportDialog.showModal();
});
byId('close-report').addEventListener('click', () => reportDialog.close());
reportDialog.addEventListener('close', () => {
  marker.remove();
  picked = null;
  reportForm.reset();
  byId('report-button').focus({ preventScroll: true });
});
reportForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (!picked) return;
  const payload = {
    lat: picked.lat, lon: picked.lng,
    kind: reportForm.elements.kind.value, description: reportForm.elements.description.value.trim(),
  };
  const submit = reportForm.querySelector('button[type="submit"]');
  if (submit.disabled) return;
  const submitLabel = submit.textContent;
  submit.disabled = true;
  submit.textContent = 'Отправляем…';
  byId('close-report').disabled = true;
  byId('form-error').textContent = '';
  const signal = AbortSignal.timeout(reportTimeoutMs);
  try {
    const response = await fetch(reportsApi, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      signal,
    });
    const result = await response.json();
    if (!response.ok) {
      byId('form-error').textContent = result.error || 'Не удалось отправить сообщение.';
      return;
    }
    reportDialog.close();
    notice(`Сообщение № ${result.id} отправлено на проверку.`);
  } catch {
    byId('form-error').textContent = signal.aborted
      ? 'Сервер не ответил за 10 секунд. Не удалось подтвердить отправку. Описание осталось в форме.'
      : 'Не удалось связаться с сервером сообщений. Описание осталось в форме.';
  } finally {
    submit.disabled = false;
    submit.textContent = submitLabel;
    byId('close-report').disabled = false;
  }
});
reportDialog.addEventListener('cancel', event => {
  if (byId('close-report').disabled) event.preventDefault();
});

byId('home-button').addEventListener('click', home);
function updateMapPosition() {
  const { lat, lng } = map.getCenter();
  byId('map-position').textContent = `${lat.toFixed(3)}° с. ш.  /  ${lng.toFixed(3)}° в. д.`;
}
map.on('moveend', updateMapPosition);
updateMapPosition();
document.querySelectorAll('input[name="mode"]').forEach(input => input.addEventListener('change', () => {
  mode = input.value;
  drawTheme();
}));
byId('community').addEventListener('change', event => {
  if (event.target.checked) {
    community.addTo(map);
    loadReports().catch(() => notice('Не удалось загрузить сообщения жителей.'));
  } else {
    community.remove();
  }
  drawTheme();
});
byId('network').addEventListener('change', event => {
  if (event.target.checked) network.addTo(map);
  else network.remove();
});

function showInfo(title, ...content) {
  byId('info-title').textContent = title;
  byId('info-content').replaceChildren(...content);
  byId('info-dialog').showModal();
}

byId('unmapped-button').addEventListener('click', async () => {
  const button = byId('unmapped-button');
  button.disabled = true;
  try {
    const records = await getJSON('data/unmapped.json');
    const items = records.map(p => {
      const entry = card(`${p.id} · ${p.title}`, [p.note, p.precision], p.links);
      entry.className = 'unmapped-item';
      return entry;
    });
    showInfo('Наблюдения без координат',
      node('p', 'Для этих записей нужно уточнить место. Они не нанесены на карту.', 'caption'), ...items);
  } catch {
    showInfo('Наблюдения без координат', node('p', 'Не удалось загрузить записи.'));
  } finally {
    button.disabled = false;
  }
});

updateNumbers();
drawTheme();
getJSON('data/base.json').then(drawBase).catch(() => notice('Не удалось загрузить подложку.'));
Promise.all(['observations', 'cells', 'attractions'].map(name => getJSON(`data/${name}.json`)))
  .then(([observations, cells, attractions]) => {
    data = { observations, cells, attractions };
    drawTheme();
    updateNumbers();
  }).catch(() => notice('Не удалось загрузить тематические слои.'));
getJSON('data/network.json').then(source => L.geoJSON(source, {
  pane: 'network', interactive: false, style: { color: '#718a81', weight: 1.4, opacity: .8 },
}).addTo(network)).catch(() => {
  byId('network').disabled = true;
  notice('Не удалось загрузить пешеходную сеть.');
});
if (remoteReportsApi) byId('report-button').hidden = false;
loadReports().then(() => {
  byId('report-button').hidden = false;
  byId('community-option').hidden = false;
  drawTheme();
}).catch(error => {
  if (!picking && !reportDialog.open && (remoteReportsApi || error.status !== 404)) {
    notice('Не удалось связаться с сервером сообщений. Карта доступна.');
  }
});
