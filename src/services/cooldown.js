
const ACTION_COOLDOWNS = Object.freeze({
    select_buy: 750,
    select_topup: 750,
    buy_confirm: 1500,
    buy_cancel: 500,
    modal_buy: 1500,
    modal_setgrowid: 1500,
})

const cooldowns = new Map()

function consumeCooldown(userId, action, now = Date.now()) {
    const duration = ACTION_COOLDOWNS[action]
    if (!duration) return 0

    const key = `${userId}:${action}`
    const expiresAt = cooldowns.get(key) || 0
    const remaining = expiresAt - now

    if (remaining > 0) return remaining

    cooldowns.set(key, now + duration)

    if (cooldowns.size > 5000) {
        for (const [storedKey, storedExpiry] of cooldowns) {
            if (storedExpiry <= now) {
                cooldowns.delete(storedKey)
            }
        }
    }

    return 0
}

module.exports = {
    ACTION_COOLDOWNS,
    consumeCooldown,
}