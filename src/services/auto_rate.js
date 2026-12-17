
const settings = require('./settings')

const API_URL = 'https://gtid.pro/api/price'
const SYNC_INTERVAL_MS = 60_000
const REQUEST_TIMEOUT_MS = 10_000
const RATE_KEY = 'gtid_buy_rate_dl'

let running = false
let timer = null

async function sync() {
    if (running) {
        return { ok: false, error: 'sync_in_progress' }
    }

    running = true

    let timeout = null
    const controller = new AbortController()

    try {
        timeout = setTimeout(
            () => controller.abort(),
            REQUEST_TIMEOUT_MS
        )

        const response = await fetch(API_URL, {
            method: 'GET',
            headers: {
                Accept: 'application/json',
            },
            signal: controller.signal,
        })

        if (!response.ok) {
            throw new Error(`GTID API HTTP ${response.status}`)
        }

        const data = await response.json()

        if (
            !data ||
            typeof data !== 'object' ||
            Array.isArray(data) ||
            data.error ||
            data.stale === true ||
            !Number.isSafeInteger(data.buy) ||
            data.buy <= 0
        ) {
            throw new Error('Invalid or stale GTID buy rate response')
        }

        const rate = data.buy
        const current = settings.getSync(RATE_KEY, 0)

        if (current !== rate) {
            await settings.set(RATE_KEY, rate)

            console.log(
                `[RATE] GTID Buy Rate updated: Rp ${rate.toLocaleString('id-ID')} per DL`
            )
        }

        return {
            ok: true,
            rate,
            updatedAt: data.updatedAt || null,
        }
    } catch (err) {
        console.warn(
            `[RATE] GTID API sync failed; keeping last valid rate: ${err.message}`
        )

        return {
            ok: false,
            error: err.message,
            rate: settings.getSync(RATE_KEY, 0),
        }
    } finally {
        if (timeout) {
            clearTimeout(timeout)
        }

        running = false
    }
}

function start() {
    if (timer) return

    timer = setInterval(sync, SYNC_INTERVAL_MS)
}

module.exports = {
    sync,
    start,
}
