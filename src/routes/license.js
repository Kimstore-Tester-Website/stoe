const express = require('express')

const ScriptAccess = require('../models/script_access')
const {
    normalizeLicenseIdentity,
    getScriptProduct,
    hasRequiredRole,
    LicenseError,
} = require('../services/license')
const { makeRateLimiter } = require('./rate-limit')

const router = express.Router()
const limited = makeRateLimiter({
    max: 120,
    windowMs: 60 * 1000,
    onLimit: (req, res) => res.status(200).type('text/plain').send('NO'),
})

async function verifyLicense(client, productId, rawLicense) {
    if (
        typeof productId !== 'string' ||
        productId.trim().length < 1 ||
        productId.trim().length > 100 ||
        typeof rawLicense !== 'string'
    ) {
        return false
    }

    let normalizedLicense

    try {
        normalizedLicense = normalizeLicenseIdentity(rawLicense)
        const product = await getScriptProduct(productId.trim().toLowerCase())

        const access = await ScriptAccess.findOne({
            productId: product.productId,
            licenseIdentity: normalizedLicense,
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
        if (error instanceof LicenseError) {
            return false
        }

        throw error
    }
}

router.get('/check', limited, async (req, res) => {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate')

    const script = req.query?.script
    const licenseIdentity = req.query?.licenseIdentity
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
        const valid = await verifyLicense(client, script, licenseIdentity)

        return res.status(200)
            .type('text/plain')
            .send(valid ? `OK|${now}|${licenseIdentity}` : 'NO')
    } catch (error) {
        console.error('[LICENSE API] Verification failed:', error.message)

        return res.status(200)
            .type('text/plain')
            .send('NO')
    }
})

module.exports = router
