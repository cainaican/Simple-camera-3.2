# Деплой сайта Night Watch Monitor (Simple-camera-3.2)

## Сервер

- **IP:** `185.251.91.104`
- **ОС:** Ubuntu 26.04 LTS (x86_64, 1 CPU, 539 МБ RAM)
- **SSH:** `ssh root@185.251.91.104` (вход по ключу; пароль в конце документа)

## Адреса доступа

| Адрес | Описание |
|---|---|
| `https://185-251-91-104.sslip.io` | Основной адрес, валидный SSL (Let's Encrypt), без предупреждений |
| `https://185.251.91.104` | Доступ по IP (браузер покажет предупреждение о несовпадении имени — ожидаемо, сертификат выпущен на sslip.io-домен) |
| `http://...` | Автоматический редирект на HTTPS (запись экрана в Chrome/Edge работает только по HTTPS) |

## Состав развёртывания

| Компонент | Что |
|---|---|
| nginx 1.28.3 | Статика из `/var/www/camera` + прокси `/api/` на чат-сервер |
| Node.js v22.23.2 | `/usr/local/bin/node` |
| Чат-сервер `server.js` | systemd-сервис `camera`, порт 3000, БД SQLite `/var/www/camera/chat.db` |
| SSL | Let's Encrypt, домен `185-251-91-104.sslip.io`, автообновление через `certbot.timer` |

## Команды управления

```bash
# Сайт/чат
systemctl status nginx          # статус nginx
systemctl status camera         # статус чат-сервера
systemctl restart camera        # перезапуск чата
journalctl -u camera -f         # логи чата

## Обновление сайта из репозитория
cd /var/www/camera
git pull origin adapt
systemctl restart camera

# Полный деплой (код + видео + HLS) — с локальной машины
./deploy.sh "коммит-сообщение"

# Обновление SSL вручную
certbot renew
```

## Что было сделано при деплое

1. Сменён истёкший пароль root, настроен вход по SSH-ключу.
2. Установлены: nginx, build-essential (для сборки sqlite3), certbot, Node.js 22 LTS.
3. Склонирован репозиторий `https://github.com/cainaican/Simple-camera-3.2.git` (ветка `adapt`) в `/var/www/camera`, установлены зависимости (`npm ci --omit=dev`).
4. `server.js` запущен как systemd-сервис `camera` (автозапуск, рестарт при падении, юзер `camera`).
5. nginx: статика + прокси `/api/` → `127.0.0.1:3000`; конфиг `/etc/nginx/sites-enabled/camera`.
6. В `app.js` исправлено: `http://localhost:3000/api/messages` → `/api/messages` (иначе чат не работал бы у посетителей).
7. Выпущен SSL-сертификат Let's Encrypt на `185-251-91-104.sslip.io`, HTTP → HTTPS редирект.

## Проверка

- Сайт: `https://185-251-91-104.sslip.io` → 200
- Чат: POST/GET `/api/messages` работает (тестовое сообщение отправлено и удалено)

## Адаптивный стриминг (HLS)

- Клиент: `hls.js` (`vendor/hls.min.js`) — старт с низкого качества, плавный подъём по скорости сети (как YouTube). Нативный HLS в Safari, фолбэк на mp4 для старых браузеров.
- Потоки генерируются локально: `./transcode-hls.sh` → `videos/hls/<cam>/desktop|mobile/master.m3u8`. Папка `videos/` в git не хранится, заливается через `deploy.sh` (rsync).
- Уровни: desktop 360p/720p (+1080p автоматически из `raw/camN.*`), mobile 240p/480p.
- nginx: MIME `.m3u8`/`.ts` уже настроен (проверено на проде). `deploy.sh` при необходимости дописывает.
- Перегенерация при новых исходниках: положить `raw/cam1.*…cam5.*` и запустить `./transcode-hls.sh` (без raw будут 360p/720p).

## Нюансы

- **Ветка `adapt` не содержит папку `videos/`**, а сайт ждёт `videos/snizu.mp4` (с fallback на `snizu.MP4`) — добавь видео на сервер (например, в `/var/www/camera/videos/`).
- Правка `app.js` на сервере **затирается при `git pull`** — лучше закоммитить её в репозиторий.
- Память сервера 539 МБ — при `npm install` на сервере не запускай параллельно тяжёлые процессы.
- Файрвол (ufw) выключен — наружу открыты порты 22, 80, 443.
- Рекомендация: после перехода на пароль-ключ можно отключить вход по паролю (`PasswordAuthentication no` в sshd).

## Доступы

- **SSH:** `root@185.251.91.104` — ключ `~/.ssh/id_ed25519` (локальный), пароль root: `KL7YPRjJilimo6O8Ub6oxNyk` (сменён при деплое; запиши надёжно)
- **Репозиторий:** https://github.com/cainaican/Simple-camera-3.2 (ветка `adapt`)
- **Пароль сервера** (старый, истёк): `xafuathiriziuc` — больше не действителен
