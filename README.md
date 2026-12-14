# Шаг по городу

Сайт тротуаров Ставрополя: состояние покрытия, пешеходная нагрузка, приоритет осмотра и сообщения жителей. Нажмите на отметку, чтобы открыть описание и ссылки на источники, если они указаны в таблице.

Публичная карта: <https://jogivi13.github.io/stavropol-sidewalk-map/>. Форма на GitHub Pages отправляет сообщения в Cloudflare, туда же, куда отправляет [карта на Cloudflare](https://stavropol-sidewalk-map.jogivi13.workers.dev/). При локальном запуске сообщения принимает Python-сервер.

## Запуск

Из папки `stavropol-site`:

```powershell
python server.py serve
```

Откройте <http://127.0.0.1:8000>. Достаточно Python 3.10+; подложка и Leaflet уже в `public/`.

Для доступа из локальной сети запустите `python server.py serve --host 0.0.0.0` и передайте пользователям адрес компьютера в этой сети. Для доступа через интернет нужен сервер с постоянным диском и HTTPS-прокси (например, Caddy или Nginx); прокси должен передавать исходный заголовок `Host`. На открытой площадке задайте ограничения частоты запросов к `POST /api/reports` на прокси. GitHub Pages может публиковать статические файлы, но не запускает этот сервер.

### Развёртывание без Cloudflare

Шаблоны в `deploy/linux/` предназначены для VPS с Ubuntu 24.04 или Debian 12. Понадобится домен или поддомен, направленный на публичный IP сервера. Карта и форма будут доступны по одному HTTPS-адресу. Форма на VPS автоматически использует местный `/api/reports`.

На сервере установите Python, Git, Nginx и Certbot, затем разверните сайт:

```bash
sudo apt update
sudo apt install python3 git nginx certbot python3-certbot-nginx
sudo useradd --system --user-group --no-create-home --shell /usr/sbin/nologin stavropol-map
sudo git clone https://github.com/jogivi13/stavropol-sidewalk-map.git /opt/stavropol-map
cd /opt/stavropol-map
sudo install -m 644 deploy/linux/stavropol-map.service /etc/systemd/system/stavropol-map.service
sudo install -m 644 deploy/linux/nginx.conf /etc/nginx/sites-available/stavropol-map
sudoedit /etc/nginx/sites-available/stavropol-map
```

Замените `map.example.ru` в настройках Nginx своим доменом. Затем включите сайт и HTTPS:

```bash
sudo ln -s /etc/nginx/sites-available/stavropol-map /etc/nginx/sites-enabled/stavropol-map
sudo systemctl daemon-reload
sudo systemctl enable --now stavropol-map
sudo nginx -t
sudo systemctl reload nginx
sudo certbot --nginx --redirect -d map.example.ru
```

В последней команде также укажите свой домен. Порты 80 и 443 должны быть доступны извне; порт 8000 используется только внутри VPS. База находится в `/var/lib/stavropol-map/reports.sqlite3`; обновление файлов из Git не перезаписывает её. Для модерации на VPS:

```bash
sudo -u stavropol-map python3 /opt/stavropol-map/server.py --db /var/lib/stavropol-map/reports.sqlite3 pending
sudo -u stavropol-map python3 /opt/stavropol-map/server.py --db /var/lib/stavropol-map/reports.sqlite3 approve ID_СООБЩЕНИЯ
```

## Сообщения жителей

Посетитель нажимает «Сообщить о дефекте», выбирает место на карте и заполняет описание. Сообщение сохраняется в `reports.sqlite3` и до проверки видно только администратору через команды:

```powershell
python server.py pending
python server.py approve ID_СООБЩЕНИЯ
python server.py reject ID_СООБЩЕНИЯ
```

Отклонить можно и уже опубликованное сообщение. Изменения видны после обновления страницы или повторного включения слоя сообщений. Чтобы сохранить сообщения при переносе сайта, перенесите файл SQLite при остановленном сервере. База находится за пределами каталога `public/`.

### Публикация карты и формы в Cloudflare

В `cloudflare/` находится конфигурация Cloudflare Workers: Worker раздаёт файлы карты из `public/` и принимает сообщения по тому же адресу. Сообщения хранятся в D1. Публичные запросы получают только одобренные записи; новые сообщения попадают в закрытую очередь базы.

1. Войдите в Cloudflare через `npx wrangler login`. В каталоге `cloudflare/` создайте базу: `npx wrangler d1 create stavropol-sidewalk-reports`.
2. Скопируйте `wrangler.example.toml` в `wrangler.toml` и впишите полученный ID базы.
3. Примените схему: `npx wrangler d1 execute stavropol-sidewalk-reports --remote --file=schema.sql`. Разверните API: `npx wrangler deploy`.
4. Откройте адрес `workers.dev`, который выдаст Cloudflare. Карта и форма будут на одном домене.

Копия на GitHub Pages использует адрес Worker из `meta[name="reports-api"]`, только если адрес сайта совпадает с `data-origin`. В конфигурации Worker `ALLOWED_ORIGIN` должен совпадать с `data-origin`. После изменения опубликуйте ветку `gh-pages`. Если сеть не пропускает запросы к `workers.dev`, карта на GitHub Pages всё равно загрузится, но отправить сообщение не получится.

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
