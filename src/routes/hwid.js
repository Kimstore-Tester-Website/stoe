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
    max: 30,
    windowMs: 60 * 1000,
})

router.post('/verify', limited, async (req, res) => {
    const { productId, hwid } = req.body || {}

    if (
        typeof productId !== 'string' ||
        productId.trim().length < 1 ||
        productId.trim().length > 100 ||
        typeof hwid !== 'string'
    ) {
        return res.status(400).json({
            valid: false,
            error: 'Invalid request',
        })
    }

    let normalizedHwid

    try {
        normalizedHwid = normalizeHwid(hwid)
    } catch (error) {
        if (error instanceof HwidError) {
            return res.status(200).json({ valid: false })
        }

        throw error
    }

    try {
        const product = await getScriptProduct(productId.trim().toLowerCase())

        const access = await ScriptAccess.findOne({
            productId: product.productId,
            hwidNormalized: normalizedHwid,
        }).select({
            discordId: 1,
            _id: 0,
        }).lean()

        if (!access) {
            return res.status(200).json({ valid: false })
        }

        const client = req.app.get('discordClient')
        const guild = client?.guilds?.cache?.first()

        if (!guild) {
            return res.status(503).json({
                valid: false,
                error: 'Verification temporarily unavailable',
            })
        }

        let member

        try {
            member = await guild.members.fetch({
                user: access.discordId,
                force: true,
            })
        } catch (error) {
            if (error?.code === 10007 || error?.code === 10013) {
                return res.status(200).json({ valid: false })
            }

            throw error
        }

        return res.status(200).json({
            valid: hasRequiredRole(member, product),
        })
    } catch (error) {
        if (error instanceof HwidError) {
            return res.status(200).json({ valid: false })
        }

        console.error('[HWID API] Verification failed:', error.message)

        return res.status(503).json({
            valid: false,
            error: 'Verification temporarily unavailable',
        })
    }
})

module.exports = router
