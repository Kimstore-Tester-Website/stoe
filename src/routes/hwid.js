const express = require('express')

const ScriptAccess = require('../models/script_access')
const {
    normalizeHwid,
    getScriptProduct,
    hasRequiredRole,
    HwidError,
} = require('../services/hwid')
const { makeRateLimiter } = require('./rate-limit')

const router = express.Router()
const limited = makeRateLimiter({
    max: 120,
    windowMs: 60 * 1000,
    onLimit: (req, res) => res.status(200).type('text/plain').send('NO'),
})

async function verifyHwid(client, productId, rawHwid) {
    if (
        typeof productId !== 'string' ||
        productId.trim().length < 1 ||
        productId.trim().length > 100 ||
        typeof rawHwid !== 'string'
    ) {
        return false
    }

    let normalizedHwid

    try {
        normalizedHwid = normalizeHwid(rawHwid)
        const product = await getScriptProduct(productId.trim().toLowerCase())

        const access = await ScriptAccess.findOne({
            productId: product.productId,
            hwidNormalized: normalizedHwid,
        }).select({
            discordId: 1,
            _id: 0,
        }).lean()

        if (!access) {
            return false
        }

        const guild = client?.guilds?.cache?.first()

        if (!guild) {
            throw new Error('Discord guild is unavailable')
        }

        let member

        try {
            member = await guild.members.fetch({
                user: access.discordId,
                force: true,
            })
        } catch (error) {
            if (error?.code === 10007 || error?.code === 10013) {
                return false
            }

            throw error
        }

        return hasRequiredRole(member, product)
    } catch (error) {
        if (error instanceof HwidError) {
            return false
        }

        throw error
    }
}

router.get('/check', limited, async (req, res) => {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate')

    const script = req.query?.script
    const hwid = req.query?.hwid
    const epoch = Number(req.query?.epoch)
    const now = Math.floor(Date.now() / 1000)

    const freshTimestamp =
        Number.isSafeInteger(epoch) &&
        Math.abs(now - epoch) <= 120

    if (!freshTimestamp) {
        return res.status(200).type('text/plain').send('NO')
    }

    try {
        const client = req.app.get('discordClient')
        const valid = await verifyHwid(client, script, hwid)

        return res.status(200)
            .type('text/plain')
            .send(valid ? 'OK' : 'NO')
    } catch (error) {
        console.error('[HWID API] Verification failed:', error.message)

        return res.status(200)
            .type('text/plain')
            .send('NO')
    }
})

module.exports = router
