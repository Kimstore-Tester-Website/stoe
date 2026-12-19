const express = require('express')

const Product = require('../models/product')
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
    onLimit: (req, res) =>
        res.status(429).type('text/plain').send('RETRY'),
})

async function verifyLicense(client, productId, rawLicense) {
    if (
        typeof productId !== 'string' ||
        productId.trim().length < 1 ||
        productId.trim().length > 100
    ) {
        return {
            valid: false,
            productName: null,
            reason: 'INVALID_PRODUCT',
        }
    }

    const normalizedProductId = productId.trim().toLowerCase()

    let product

    try {
        product = await getScriptProduct(normalizedProductId)
    } catch (error) {
        if (error instanceof LicenseError) {
            let productName = null

            // getScriptProduct throws ROLE_NOT_CONFIGURED after finding the
            // product. Fetch its name separately so the client can still
            // identify which product rejected the license.
            if (error.code === 'ROLE_NOT_CONFIGURED') {
                const productMetadata = await Product.findOne({
                    productId: normalizedProductId,
                    isScript: true,
                }).select({
                    name: 1,
                    _id: 0,
                }).lean()

                productName = productMetadata?.name || null
            }

            return {
                valid: false,
                productName,
                reason: error.code,
            }
        }

        throw error
    }

    const productName = String(product.name || 'Unknown Product')

    let normalizedLicense

    try {
        normalizedLicense = normalizeLicenseIdentity(rawLicense)
    } catch (error) {
        if (error instanceof LicenseError) {
            return {
                valid: false,
                productName,
                reason: error.code,
            }
        }

        throw error
    }

    const access = await ScriptAccess.findOne({
        productId: product.productId,
        licenseIdentity: normalizedLicense,
    }).select({
        discordId: 1,
        _id: 0,
    }).lean()

    if (!access) {
        return {
            valid: false,
            productName,
            reason: 'LICENSE_NOT_REGISTERED',
        }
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
            return {
                valid: false,
                productName,
                reason: 'DISCORD_MEMBER_NOT_FOUND',
            }
        }

        throw error
    }

    if (!hasRequiredRole(member, product)) {
        return {
            valid: false,
            productName,
            reason: 'MISSING_SCRIPT_ROLE',
        }
    }

    return {
        valid: true,
        productName,
        reason: null,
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
        return res.status(200)
            .type('text/plain')
            .send('NO||INVALID_TIMESTAMP')
    }

    try {
        const client = req.app.get('discordClient')
        const result = await verifyLicense(
            client,
            script,
            licenseIdentity
        )

        const encodedName = encodeURIComponent(
            result.productName || ''
        )

        if (!result.valid) {
            return res.status(200)
                .type('text/plain')
                .send(`NO|${encodedName}|${result.reason}`)
        }

        return res.status(200)
            .type('text/plain')
            .send(
                `OK|${now}|${licenseIdentity}|${encodedName}`
            )
    } catch (error) {
        console.error('[LICENSE API] Verification failed:', error.message)

        return res.status(503)
            .set('Retry-After', '5')
            .type('text/plain')
            .send('TEMPORARY_ERROR')
    }
})

module.exports = router
