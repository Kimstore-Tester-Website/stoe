
const LicenseTransferPayment = require('../models/license_transfer_payment')
const settings = require('./settings')
const { formatProductPrice } = require('./currency')
const config = require('../config')

function resolveLicenseQrisStatus(request) {
    if (
        request.paymentStatus === 'pending' &&
        request.applicationStatus === 'manual_review'
    ) {
        return 'manual_review_pending'
    }

    if (request.paymentStatus === 'paid') {
        if (request.applicationStatus === 'applied') {
            return 'success'
        }

        if (request.applicationStatus === 'manual_review') {
            return request.manualReviewResolvedAt
                ? 'resolved'
                : 'manual_review'
        }

        return 'processing'
    }

    if (request.paymentStatus === 'expired') {
        return 'expired'
    }

    if (request.paymentStatus === 'failed') {
        return 'failed'
    }

    return null
}

function buildLicenseQrisDmContent(request, status) {
    const messages = {
        success: [
            `${config.emoji.success} **LICENSE IDENTITY CHANGE SUCCESSFUL**`,
            '',
            `${config.emoji.arrow} Your payment has been verified.`,
            `${config.emoji.arrow} Your new License Identity is now active.`,
        ],

        manual_review: [
            `${config.emoji.success} **PAYMENT RECEIVED**`,
            '',
            `${config.emoji.arrow} Your payment has been verified.`,
            `${config.emoji.arrow} Your License Identity change requires manual review.`,
            `${config.emoji.arrow} Your previous License Identity remains active until the issue is resolved.`,
            `${config.emoji.arrow} Please contact the Store Owner.`,
        ],

        manual_review_pending: [
            `${config.emoji.warning} **REQUEST PAUSED FOR OWNER REVIEW**`,
            '',
            `${config.emoji.arrow} This QRIS request needs manual review before it can continue.`,
            `${config.emoji.arrow} Do not pay this QR code unless the Store Owner confirms it is still valid.`,
            `${config.emoji.arrow} Please contact the Store Owner.`,
        ],

        resolved: [
            `${config.emoji.success} **OWNER REVIEW COMPLETED**`,
            '',
            `${config.emoji.arrow} Your payment was verified.`,
            `${config.emoji.arrow} The Store Owner has completed the manual review.`,
            `${config.emoji.arrow} Check your current LICENSE in the Buyer Control Panel.`,
        ],

        processing: [
            `${config.emoji.success} **PAYMENT RECEIVED**`,
            '',
            `${config.emoji.arrow} Your payment has been verified.`,
            `${config.emoji.arrow} Your License Identity change is being processed.`,
        ],

        expired: [
            `${config.emoji.error} **QRIS PAYMENT EXPIRED**`,
            '',
            `${config.emoji.arrow} Your payment session has expired.`,
            `${config.emoji.arrow} Your previous License Identity remains active.`,
        ],

        failed: [
            `${config.emoji.error} **QRIS PAYMENT FAILED**`,
            '',
            `${config.emoji.arrow} Your payment could not be completed.`,
            `${config.emoji.arrow} Your previous License Identity remains active.`,
        ],
    }

    const lines = messages[status]

    if (!lines) {
        return null
    }

    return [
        ...lines,
        '',
        `${config.emoji.arrow} Product: **${request.productId}**`,
        `${config.emoji.arrow} Previous License Identity: \`${request.oldLicenseIdentity}\``,
        `${config.emoji.arrow} Requested License Identity: \`${request.newLicenseIdentity}\``,
        `${config.emoji.arrow} Change Price: **${formatProductPrice(request.changePriceIDR, settings.getSync('gtid_buy_rate_dl', 0))}**`,
        `${config.emoji.arrow} Order ID: \`${request.transactionId}\``,
    ].join('\n')
}

async function updateLicenseTransferQrisDmStatus(client, request) {
    if (
        !client ||
        !request?._id ||
        !request.qrisDmChannelId ||
        !request.qrisDmMessageId
    ) {
        return false
    }

    try {
        const latest = await LicenseTransferPayment.findById(request._id)

        if (!latest) {
            return false
        }

        const status = resolveLicenseQrisStatus(latest)
        const content = buildLicenseQrisDmContent(latest, status)

        if (!content) {
            return false
        }

        if (latest.qrisDmLastStatus === status) {
            return true
        }

        const channel = await client.channels.fetch(
            latest.qrisDmChannelId
        )

        if (!channel?.isDMBased()) {
            throw new Error('LICENSE QRIS DM channel is unavailable')
        }

        const message = await channel.messages.fetch(
            latest.qrisDmMessageId
        )

        const current = await LicenseTransferPayment.findById(latest._id)

        if (!current) {
            return false
        }

        const currentStatus = resolveLicenseQrisStatus(current)

        if (currentStatus !== status) {
            return updateLicenseTransferQrisDmStatus(client, current)
        }

        await message.edit({
            content,
            attachments: [],
        })

        await LicenseTransferPayment.updateOne(
            { _id: latest._id },
            {
                $set: {
                    qrisDmLastStatus: status,
                    qrisDmLastError: null,
                    updatedAt: new Date(),
                },
            }
        )

        return true
    } catch (error) {
        await LicenseTransferPayment.updateOne(
            { _id: request._id },
            {
                $set: {
                    qrisDmLastError: String(error.message).slice(0, 800),
                    updatedAt: new Date(),
                },
            }
        ).catch(() => {})

        console.warn(
            '[LICENSE QRIS DM STATUS] Failed to update:',
            request.transactionId,
            error.message
        )

        return false
    }
}

module.exports = {
    updateLicenseTransferQrisDmStatus,
    resolveLicenseQrisStatus,
}
