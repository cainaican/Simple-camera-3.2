const express = require('express');
const cors = require('cors');
const path = require('path');
const sqlite3 = require('sqlite3').verbose();
const fs = require('fs');

const app = express();
const PORT = 3000;

// ===== ИНИЦИАЛИЗАЦИЯ БАЗЫ ДАННЫХ =====
const DB_PATH = path.join(__dirname, 'chat.db');

// Создаем или открываем базу данных
const db = new sqlite3.Database(DB_PATH, (err) => {
    if (err) {
        console.error('Ошибка открытия базы данных:', err.message);
    } else {
        console.log('База данных подключена:', DB_PATH);
        initializeDatabase();
    }
});

// Создание таблицы, если её нет
function initializeDatabase() {
    db.run(`
        CREATE TABLE IF NOT EXISTS messages (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT NOT NULL,
            text TEXT NOT NULL,
            timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
        )
    `, (err) => {
        if (err) {
            console.error('Ошибка создания таблицы:', err.message);
        } else {
            console.log('Таблица messages готова');
            // Очищаем старые сообщения (оставляем только 100 последних)
            cleanupOldMessages();
        }
    });
}

// Очистка старых сообщений (оставляем только 100 последних)
function cleanupOldMessages() {
    db.run(`
        DELETE FROM messages 
        WHERE id NOT IN (
            SELECT id FROM messages 
            ORDER BY id DESC 
            LIMIT 100
        )
    `, (err) => {
        if (err) {
            console.error('Ошибка очистки старых сообщений:', err.message);
        } else {
            console.log('Старые сообщения очищены (макс. 100)');
        }
    });
}

// ===== ПЕРИОДИЧЕСКАЯ ОЧИСТКА (раз в час) =====
setInterval(cleanupOldMessages, 60 * 60 * 1000);

// ===== МИДЛВАРЫ =====
app.use(cors());
app.use(express.json({ limit: '10kb' }));
app.use(express.static(path.join(__dirname, 'public')));

// ===== КОНСТАНТЫ =====
const MAX_MESSAGE_LENGTH = 300;
const MESSAGES_PER_MINUTE_LIMIT = 5;
const BAN_DURATION_MS = 30 * 60 * 1000; // 30 минут

// ===== АНТИ-СПАМ СИСТЕМА (в памяти) =====
const userMessages = new Map(); // username -> { timestamps: [], bannedUntil: null }

// ===== ВАЛИДАЦИЯ И ОЧИСТКА ТЕКСТА =====
function sanitizeText(text) {
    if (!text) return '';
    let cleaned = text
        .replace(/[<>]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
    
    if (cleaned.length > MAX_MESSAGE_LENGTH) {
        cleaned = cleaned.substring(0, MAX_MESSAGE_LENGTH);
    }
    
    return cleaned;
}

function getClientUsername(req) {
    let username = req.body.username || 'Аноним';
    if (username.length > 30) username = username.substring(0, 30);
    username = username.replace(/[<>]/g, '');
    return username || 'Аноним';
}

// ===== ПРОВЕРКА СПАМА =====
function checkSpam(username) {
    const now = Date.now();
    
    if (!userMessages.has(username)) {
        userMessages.set(username, { timestamps: [], bannedUntil: null });
    }
    
    const userData = userMessages.get(username);
    
    // Проверка бана
    if (userData.bannedUntil && now < userData.bannedUntil) {
        const remainingMs = userData.bannedUntil - now;
        const remainingMinutes = Math.ceil(remainingMs / 60000);
        return { 
            blocked: true, 
            reason: `Вы забанены за спам. Осталось ${remainingMinutes} мин.`,
            remainingMs
        };
    }
    
    // Очистка старых меток
    const oneMinuteAgo = now - 60000;
    userData.timestamps = userData.timestamps.filter(t => t > oneMinuteAgo);
    
    // Проверка лимита
    if (userData.timestamps.length >= MESSAGES_PER_MINUTE_LIMIT) {
        userData.bannedUntil = now + BAN_DURATION_MS;
        userData.timestamps = [];
        return { 
            blocked: true, 
            reason: `Превышен лимит сообщений (${MESSAGES_PER_MINUTE_LIMIT} в минуту). Бан на 30 минут.`,
            remainingMs: BAN_DURATION_MS
        };
    }
    
    userData.timestamps.push(now);
    return { blocked: false };
}

// ===== API ЭНДПОИНТЫ =====

// Получение всех сообщений
app.get('/api/messages', (req, res) => {
    db.all(`
        SELECT id, username, text, 
               datetime(timestamp, 'localtime') as timestamp 
        FROM messages 
        ORDER BY id DESC 
        LIMIT 100
    `, (err, rows) => {
        if (err) {
            console.error('Ошибка получения сообщений:', err);
            return res.status(500).json({ error: 'Ошибка базы данных' });
        }
        
        // Переворачиваем для хронологического порядка
        const messages = rows.reverse();
        res.json(messages);
    });
});

// Отправка нового сообщения
app.post('/api/messages', (req, res) => {
    try {
        // Валидация запроса
        if (!req.body || typeof req.body !== 'object') {
            return res.status(400).json({ error: 'Неверный формат запроса' });
        }
        
        const username = getClientUsername(req);
        let text = req.body.text || '';
        
        // Санитизация
        text = sanitizeText(text);
        
        if (!text || text.length === 0) {
            return res.status(400).json({ error: 'Сообщение не может быть пустым' });
        }
        
        // Проверка спама
        const spamCheck = checkSpam(username);
        if (spamCheck.blocked) {
            return res.status(429).json({ 
                error: spamCheck.reason,
                bannedUntil: spamCheck.remainingMs 
            });
        }
        
        // Сохранение в базу данных
        db.run(`
            INSERT INTO messages (username, text) 
            VALUES (?, ?)
        `, [username, text], function(err) {
            if (err) {
                console.error('Ошибка сохранения сообщения:', err);
                return res.status(500).json({ error: 'Ошибка сохранения' });
            }
            
            // Возвращаем созданное сообщение
            db.get(`
                SELECT id, username, text, 
                       datetime(timestamp, 'localtime') as timestamp 
                FROM messages 
                WHERE id = ?
            `, [this.lastID], (err, row) => {
                if (err) {
                    console.error('Ошибка получения сообщения:', err);
                    return res.status(500).json({ error: 'Ошибка получения' });
                }
                
                res.status(201).json(row);
                
                // Асинхронная очистка старых сообщений
                cleanupOldMessages();
            });
        });
        
    } catch (error) {
        console.error('Ошибка при обработке сообщения:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});

// ===== ДОПОЛНИТЕЛЬНЫЙ ЭНДПОИНТ ДЛЯ СТАТИСТИКИ =====
app.get('/api/stats', (req, res) => {
    db.get('SELECT COUNT(*) as total FROM messages', (err, row) => {
        if (err) {
            return res.status(500).json({ error: 'Ошибка статистики' });
        }
        res.json({
            totalMessages: row.total,
            maxMessages: 100,
            usersOnline: userMessages.size
        });
    });
});

// ===== ЗАКРЫТИЕ БАЗЫ ДАННЫХ ПРИ ОСТАНОВКЕ =====
process.on('SIGINT', () => {
    console.log('\nЗакрытие базы данных...');
    db.close((err) => {
        if (err) {
            console.error('Ошибка закрытия БД:', err);
        } else {
            console.log('База данных закрыта');
        }
        process.exit(0);
    });
});

// ===== ЗАПУСК СЕРВЕРА =====
app.listen(PORT, () => {
    console.log(`\n🚀 Чат-сервер запущен на http://localhost:${PORT}`);
    console.log(`📊 База данных: ${DB_PATH}`);
    console.log(`📝 Лимит сообщений: 100`);
    console.log(`📏 Макс. длина: ${MAX_MESSAGE_LENGTH}`);
    console.log(`⏱️  Лимит спама: ${MESSAGES_PER_MINUTE_LIMIT} сообщений/мин`);
    console.log(`⛔ Бан: ${BAN_DURATION_MS/60000} минут\n`);
});