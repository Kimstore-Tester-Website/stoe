require('dotenv').config()

const REQUIRED = [
    'DISCORD_TOKEN',
    'MONGO_URI',
    'OWNER_ROLE_ID',
    'DEPOSIT_SECRET',
]

const OPTIONAL = [
    'DEPOSIT_PORT',
    'DEPOSIT_WORLD',
    'BACKUP_USER_IDS',
    'CONTROL_PANEL_CHANNEL_IDS',
    'LICENSE_BUYER_PANEL_CHANNEL_ID',
    'LOG_PURCHASE_CHANNEL_ID',
    'LOG_DEPOSIT_CHANNEL_ID',
    'LOG_RESTOCK_CHANNEL_ID',
    'LICENSE_LOG_CHANNEL_ID',
    'FINTAR_API_KEY',
    'FINTAR_WEBHOOK_SECRET',
]

function loadEnv() {
    const missing = REQUIRED.filter(key => {
        const v = process.env[key]
        return v === undefined || String(v).trim() === ''
    })

    if (missing.length > 0) {
        console.error('[ENV] Missing or empty required variables in .env:')
        for (const key of missing) console.error(`        - ${key}`)
        console.error('[ENV] Copy .env.example to .env, fill in every value, then run again.')
        process.exit(1)
    }

    const emptyOptional = OPTIONAL.filter(key => {
        const v = process.env[key]
        return v === undefined || String(v).trim() === ''
    })
    if (emptyOptional.length > 0) {
        console.warn('[ENV] Empty optional variables (related features disabled): ' + emptyOptional.join(', '))
    }

    return { ...process.env }
}

module.exports = { loadEnv, REQUIRED, OPTIONAL }
