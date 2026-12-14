# Шаг по городу

Сайт тротуаров Ставрополя: состояние покрытия, пешеходная нагрузка, приоритет осмотра и сообщения жителей. Нажмите на отметку, чтобы открыть описание и ссылки на источники, если они указаны в таблице.

Публичная карта: <https://jogivi13.github.io/stavropol-sidewalk-map/>. GitHub Pages размещает карту; для публичного приёма сообщений нужно подключить API. При локальном запуске API обслуживает Python-сервер.

## Запуск

Из папки `stavropol-site`:

```powershell
python server.py serve
```

Откройте <http://127.0.0.1:8000>. Достаточно Python 3.10+; подложка и Leaflet уже в `public/`.

Для доступа из локальной сети запустите `python server.py serve --host 0.0.0.0` и передайте пользователям адрес компьютера в этой сети. Для доступа через интернет нужен сервер с постоянным диском и HTTPS-прокси (например, Caddy или Nginx); прокси должен передавать исходный заголовок `Host`. На открытой площадке задайте ограничения частоты запросов к `POST /api/reports` на прокси. GitHub Pages может публиковать статические файлы, но не запускает этот сервер.

## Сообщения жителей

Посетитель нажимает «Сообщить о дефекте», выбирает место на карте и заполняет описание. Сообщение сохраняется в `reports.sqlite3` и до проверки видно только администратору через команды:

```powershell
python server.py pending
python server.py approve ID_СООБЩЕНИЯ
python server.py reject ID_СООБЩЕНИЯ
```

Отклонить можно и уже опубликованное сообщение. Изменения видны после обновления страницы или повторного включения слоя сообщений. Чтобы сохранить сообщения при переносе сайта, перенесите файл SQLite при остановленном сервере. База находится за пределами каталога `public/`.

### Подключение публичной формы

GitHub Pages не запускает Python. В `cloudflare/` лежит отдельный API для Cloudflare Workers и база D1. Публичные запросы получают только одобренные записи; новые сообщения попадают в закрытую очередь базы.

1. Войдите в Cloudflare через `npx wrangler login`. В каталоге `cloudflare/` создайте базу: `npx wrangler d1 create stavropol-sidewalk-reports`.
2. Скопируйте `wrangler.example.toml` в `wrangler.toml`, впишите полученный ID базы. `ALLOWED_ORIGIN` должен совпадать с адресом сайта без пути.
3. Примените схему: `npx wrangler d1 execute stavropol-sidewalk-reports --remote --file=schema.sql`. Разверните API: `npx wrangler deploy`.
4. В `public/index.html` укажите полный HTTPS-адрес Worker с `/api/reports` в `meta[name="reports-api"]` и заново опубликуйте `public/` в ветке `gh-pages`. При запуске Python-сервера для локальной базы оставьте поле пустым.

Модерация через консоль D1 в Cloudflare:

```sql
SELECT id, lat, lon, kind, description, created FROM reports
WHERE status = 'pending' ORDER BY created;
UPDATE reports SET status = 'approved' WHERE id = 'ID_СООБЩЕНИЯ';
```

Для отказа укажите `rejected` вместо `approved`. Локальная база SQLite и D1 хранят сообщения отдельно.

## Обновление слоёв

Исходник — `../Stavropol_Map_Data.xlsx`, подложка — GeoJSON из той же папки «Проект». Геометрии из книги переводятся из EPSG:32637 в WGS 84 для веб-карты. Записи без координат доступны отдельным списком.

```powershell
python -m pip install openpyxl pyproj shapely
python build_data.py
```

Файлы `observations.json`, `cells.json`, `attractions.json` и `network.json` в `public/data/` — слои GeoJSON, которые можно открыть в QGIS. `base.json` и `unmapped.json` содержат служебные данные сайта. Подложка и справочная сеть: © OpenStreetMap contributors.
