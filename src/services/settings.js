const Setting = require('../models/setting')

const cache = new Map()

async function init() {
    const docs = await Setting.find({})

    cache.clear()

    for (const doc of docs) {
        cache.set(doc.key, doc.value)
    }
}

function getSync(key, fallback = null) {
    if (!cache.has(key)) {
        return fallback
    }

    return cache.get(key)
}

async function get(key, fallback = null) {
    const doc = await Setting.findOne({ key })

    if (!doc) {
        return fallback
    }

    cache.set(key, doc.value)

    return doc.value
}

async function set(key, value) {
    await Setting.findOneAndUpdate(
        { key },
        { $set: { value, updatedAt: new Date() } },
        { upsert: true }
    )

    cache.set(key, value)
}

module.exports = { init, getSync, get, set }
