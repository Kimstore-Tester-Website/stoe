const config = require('../config')
const FintarEvent = require('../models/fintar_event')
const Purchase = require('../models/purchase')
const fintar = require('./fintar')
const crypto = require('crypto')
const {
    updateQrisDmStatus,
} = require('./qris_dm_status')

const {
    allocateQrisPurchase,
} = require('./qris_fulfillment')

const {
    deliverQrisPurchase,
} = require('./qris_delivery')

const {
    sendBackupDM,
} = require('./logs')

const {
    processLicenseTransferWebhook,
} = require('./license_transfer_fintar_webhook')

const { publishPurchaseHistory } = require('./purchase_history')

const SUPPORTED_EVENTS = new Set([
    'payment.paid',
    'payment.expired',
    'payment.failed',
])

const PROCESSING_TIMEOUT_MS = 5 * 60 * 1000

function validatePaymentData(data) {
    if (!data || typeof data !== 'object') {
        throw new Error('Missing Fintar event data')
    }

    const paymentRequestId = data.payment_request_id
    const externalId = data.external_id
    const amount = Number(data.amount)
    const fee = Number(data.fee)
    const net = Number(data.net)
    const feeBearer = String(data.fee_bearer || '').toLowerCase()
    const currency = String(data.currency || '').toUpperCase()
    const status = data.status == null
        ? null
        : String(data.status).toLowerCase()

    if (
        typeof paymentRequestId !== 'string' ||
        !paymentRequestId ||
        typeof externalId !== 'string' ||
        !externalId ||
        !Number.isSafeInteger(amount) ||
        amount <= 0 ||
        !Number.isSafeInteger(fee) ||
        fee < 0 ||
        !Number.isSafeInteger(net) ||
        net <= 0 ||
        amount !== fee + net ||
        !['merchant', 'customer'].includes(feeBearer) ||
        currency !== 'IDR' ||
        (
            status !== null &&
            ![
                'pending',
                'succeeded',
                'expired',
                'canceled',
                'failed',
            ].includes(status)
        )
    ) {
        throw new Error('Invalid Fintar payment data')
    }

    return {
        paymentRequestId,
        externalId,
        amount,
        fee,
        net,
        feeBearer,
        currency,
        status,
    }
}

async function createOrLoadEvent(event, payment) {
    try {
        return await FintarEvent.create({
            eventId: event.id,
            eventType: event.type,
            paymentRequestId: payment.paymentRequestId,
            externalId: payment.externalId,
            amount: payment.amount,
            currency: payment.currency,
            livemode: event.livemode === true,
            processingStatus: 'pending',
        })
    } catch (error) {
        if (error.code !== 11000) {
            throw error
        }

        const existing = await FintarEvent.findOne({
            eventId: event.id,
        })

        if (!existing) {
            throw error
        }

        if (
            existing.eventType !== event.type ||
            existing.paymentRequestId !== payment.paymentRequestId ||
            existing.externalId !== payment.externalId ||
            existing.amount !== payment.amount ||
            existing.currency !== payment.currency ||
            existing.livemode !== (event.livemode === true)
        ) {
            throw new Error(
                'Fintar event ID was reused with different payment data'
            )
        }

        return existing
    }
}

async function claimEvent(eventId) {
    const now = new Date()
    const staleBefore = new Date(
        now.getTime() - PROCESSING_TIMEOUT_MS
    )

    const attemptId = crypto.randomUUID()

    const claimed = await FintarEvent.findOneAndUpdate(
        {
            eventId,
            $or: [
                {
                    processingStatus: {
                        $in: ['pending', 'failed'],
                    },
                },
                {
                    processingStatus: 'processing',
                    processingStartedAt: {
                        $lte: staleBefore,
                    },
                },
                {
                    processingStatus: 'processing',
                    processingStartedAt: null,
                },
            ],
        },
        {
            $set: {
                processingStatus: 'processing',
                processingStartedAt: now,
                processingAttemptId: attemptId,
                lastError: null,
            },
        },
        {
            new: true,
        }
    )

    if (claimed) {
        return {
            claimed: true,
            record: claimed,
            attemptId,
        }
    }

    const current = await FintarEvent.findOne({
        eventId,
    })

    if (current?.processingStatus === 'processed') {
        return { duplicate: true }
    }

    if (current?.processingStatus === 'processing') {
        return { inProgress: true }
    }

    throw new Error('Unable to claim Fintar event')
}

async function findAndValidatePurchase(payment) {
    const purchase = await Purchase.findOne({
        paymentMethod: 'qris',
        $or: [
            {
                fintarTransactionId: payment.paymentRequestId,
            },
            {
                fintarExternalId: payment.externalId,
            },
        ],
    })

    if (!purchase) {
        throw new Error('QRIS purchase not found')
    }

    if (
        purchase.fintarExternalId !== payment.externalId
    ) {
        throw new Error('Fintar external ID mismatch')
    }

    if (
        purchase.fintarTransactionId &&
        purchase.fintarTransactionId !== payment.paymentRequestId
    ) {
        throw new Error('Fintar transaction ID mismatch')
    }

    const isCustomerFee =
        purchase.fintarBuyerAmountIDR != null

    if (isCustomerFee) {
        if (
            payment.feeBearer !== 'customer' ||
            payment.net !== purchase.totalPriceIDR ||
            payment.amount !== purchase.fintarBuyerAmountIDR ||
            (
                purchase.fintarFeeIDR != null &&
                payment.fee !== purchase.fintarFeeIDR
            )
        ) {
            throw new Error('Fintar customer-fee payment amount mismatch')
        }
    } else if (
        payment.feeBearer !== 'merchant' ||
        payment.amount !== purchase.totalPriceIDR
    ) {
        throw new Error('Fintar merchant-fee payment amount mismatch')
    }

    if (!purchase.fintarTransactionId) {
        const linked = await Purchase.findOneAndUpdate(
            {
                _id: purchase._id,
                fintarTransactionId: null,
                fintarExternalId: payment.externalId,
            },
            {
                $set: {
                    fintarTransactionId: payment.paymentRequestId,
                },
            },
            {
                new: true,
            }
        )

        if (!linked) {
            throw new Error(
                'Unable to link Fintar transaction to purchase'
            )
        }

        return linked
    }

    return purchase
}

async function claimCompensationNotice(purchaseId, field) {
    const claimed = await Purchase.findOneAndUpdate(
        {
            _id: purchaseId,
            $or: [
                { [field]: 'pending' },
                { [field]: null },
            ],
        },
        {
            $set: {
                [field]: 'sending',
            },
        },
        {
            new: true,
        }
    )

    return Boolean(claimed)
}

async function sendCompensationNotifications(client, purchase) {
    const notice = [
        `${config.emoji.verify} **QRIS Purchase Update**`,
        '',
        `${config.emoji.arrow} Product: **${purchase.productName}**`,
        `${config.emoji.arrow} Order ID: \`${purchase.transactionId}\``,
        `${config.emoji.arrow} Your payment was received, but the product stock ran out.`,
        `${config.emoji.arrow} **${purchase.compensationWL} WL** has been credited to your balance.`,
    ].join('\n')

    const buyerClaimed = await claimCompensationNotice(
        purchase._id,
        'qrisCompensationBuyerNoticeState'
    )

    if (buyerClaimed) {
        try {
            if (!client) {
                throw new Error('Discord client unavailable')
            }

            const buyer = await client.users.fetch(purchase.discordId)
            await buyer.send(notice)

            await Purchase.updateOne(
                {
                    _id: purchase._id,
                    qrisCompensationBuyerNoticeState: 'sending',
                },
                {
                    $set: {
                        qrisCompensationBuyerNoticeState: 'sent',
                    },
                }
            )
        } catch (error) {
            await Purchase.updateOne(
                {
                    _id: purchase._id,
                    qrisCompensationBuyerNoticeState: 'sending',
                },
                {
                    $set: {
                        qrisCompensationBuyerNoticeState: 'unknown',
                    },
                }
            )

            console.warn(
                '[QRIS COMPENSATION] Buyer notification outcome is unknown:',
                purchase.transactionId,
                error.message
            )
        }
    }

    const backupClaimed = await claimCompensationNotice(
        purchase._id,
        'qrisCompensationBackupNoticeState'
    )

    if (backupClaimed) {
        try {
            await sendBackupDM(
                client,
                [
                    '**QRIS STOCK-OUT COMPENSATION**',
                    `Transaction: ${purchase.transactionId}`,
                    `Buyer: ${purchase.discordId}`,
                    `Product: ${purchase.productName}`,
                    `WL credited: ${purchase.compensationWL}`,
                ].join('\n')
            )

            await Purchase.updateOne(
                {
                    _id: purchase._id,
                    qrisCompensationBackupNoticeState: 'sending',
                },
                {
                    $set: {
                        qrisCompensationBackupNoticeState: 'sent',
                    },
                }
            )
        } catch (error) {
            await Purchase.updateOne(
                {
                    _id: purchase._id,
                    qrisCompensationBackupNoticeState: 'sending',
                },
                {
                    $set: {
                        qrisCompensationBackupNoticeState: 'unknown',
                    },
                }
            )

            console.warn(
                '[QRIS COMPENSATION] Backup notification outcome is unknown:',
                purchase.transactionId,
                error.message
            )
        }
    }
}

async function processPaidPurchase(purchase, client) {
    await Purchase.updateOne(
        {
            _id: purchase._id,
            paymentMethod: 'qris',
            paymentStatus: {
                $in: ['pending', 'expired', 'failed'],
            },
        },
        {
            $set: {
                paymentStatus: 'paid',
                paymentPaidAt: new Date(),
                qrisActive: false,
            },
        }
    )

    const current = await Purchase.findById(purchase._id)

    if (!current || current.paymentStatus !== 'paid') {
        throw new Error('Purchase could not be confirmed as paid')
    }

    let fulfillment

    try {
        fulfillment = await allocateQrisPurchase(current._id)
    } catch (error) {
        if (error.message !== 'Paid purchase product no longer exists') {
            throw error
        }

        await Purchase.updateOne(
            {
                _id: current._id,
                paymentStatus: 'paid',
                fulfillmentStatus: 'pending',
            },
            {
                $set: {
                    fulfillmentStatus: 'manual_review',
                    lastDeliveryError:
                        'Product no longer exists after payment. Manual resolution is required; no stock or WL compensation was issued.',
                },
            }
        )

        const latest = await Purchase.findById(current._id)

        if (latest?.fulfillmentStatus !== 'manual_review') {
            throw new Error('Unable to persist missing-product manual review')
        }

        await updateQrisDmStatus(client, latest, 'manual_review')

        await sendBackupDM(
            client,
            [
                '**QRIS PAID ORDER NEEDS MANUAL REVIEW**',
                `Transaction: ${latest.transactionId}`,
                `Buyer: ${latest.discordId}`,
                `Product: ${latest.productName}`,
                'Reason: Product no longer exists. No automatic compensation was issued.',
            ].join('\n')
        )

        return {
            paid: true,
            fulfillmentStatus: 'manual_review',
        }
    }

    if (fulfillment?.error) {
        throw new Error(`QRIS fulfillment failed: ${fulfillment.error}`)
    }

    if (
        fulfillment?.compensated ||
        fulfillment?.status === 'compensated'
    ) {
        const latest = await Purchase.findById(current._id)

        if (!latest || latest.fulfillmentStatus !== 'compensated') {
            throw new Error('WL compensation was not durably confirmed')
        }

        await updateQrisDmStatus(client, latest, 'compensated')
        await sendCompensationNotifications(client, latest)

        return {
            paid: true,
            fulfillmentStatus: 'compensated',
        }
    }

    if (
        fulfillment?.allocated ||
        (
            fulfillment?.alreadyProcessed &&
            fulfillment.status === 'delivering'
        )
    ) {
        if (!client) {
            throw new Error('Discord client is unavailable for QRIS delivery')
        }

        const delivery = await deliverQrisPurchase(client, current._id)

        if (delivery?.manualReview) {
            const latest = await Purchase.findById(current._id)
            await updateQrisDmStatus(client, latest || current, 'manual_review')

            return {
                paid: true,
                fulfillmentStatus: 'manual_review',
            }
        }

        if (delivery?.delivered) {
            const latest = await Purchase.findById(current._id)
            await updateQrisDmStatus(client, latest || current, 'success')
            if (latest?.fulfillmentStatus === 'delivered') {
                await publishPurchaseHistory(client, latest)
            }

            return {
                paid: true,
                fulfillmentStatus: 'delivered',
            }
        }

        if (delivery?.skipped) {
            throw new Error(
                'QRIS delivery is owned by another worker; event remains retryable'
            )
        }

        throw new Error('QRIS delivery did not reach a confirmed state')
    }

    if (
        fulfillment?.alreadyProcessed &&
        ['delivered', 'manual_review', 'compensated'].includes(
            fulfillment.status
        )
    ) {
        const latest = await Purchase.findById(current._id)

        if (latest) {
            const status = latest.fulfillmentStatus === 'delivered'
                ? 'success'
                : latest.fulfillmentStatus

            await updateQrisDmStatus(client, latest, status)

            if (latest.fulfillmentStatus === 'compensated') {
                await sendCompensationNotifications(client, latest)
            }
            if (latest.fulfillmentStatus === 'delivered') {
                await publishPurchaseHistory(client, latest)
            }
        }

        return {
            paid: true,
            fulfillmentStatus: fulfillment.status,
        }
    }

    throw new Error(
        'Unexpected QRIS fulfillment result: ' +
        JSON.stringify(fulfillment)
    )
}

async function reconcileExpiredQrisPurchase(purchase, client) {
    if (
        !purchase ||
        purchase.paymentMethod !== 'qris' ||
        purchase.qrisActive !== true ||
        !purchase.fintarTransactionId ||
        !purchase.fintarExpiresAt ||
        new Date(purchase.fintarExpiresAt).getTime() > Date.now()
    ) {
        return { skipped: true, reason: 'not_eligible' }
    }

    const transaction = await fintar.getTransaction(
        purchase.fintarTransactionId
    )

    const valid =
        transaction &&
        transaction.id === purchase.fintarTransactionId &&
        transaction.external_id === purchase.fintarExternalId &&
        transaction.livemode === true &&
        transaction.payment_method === 'qris' &&
        String(transaction.currency).toUpperCase() === 'IDR' &&
        Number.isSafeInteger(Number(transaction.amount)) &&
        Number.isSafeInteger(Number(transaction.fee)) &&
        Number.isSafeInteger(Number(transaction.net)) &&
        Number(transaction.fee) >= 0 &&
        Number(transaction.amount) ===
            Number(transaction.fee) + Number(transaction.net) &&
        (
            purchase.fintarBuyerAmountIDR != null
                ? (
                    transaction.fee_bearer === 'customer' &&
                    Number(transaction.amount) === purchase.fintarBuyerAmountIDR &&
                    Number(transaction.net) === purchase.totalPriceIDR &&
                    (
                        purchase.fintarFeeIDR == null ||
                        Number(transaction.fee) === purchase.fintarFeeIDR
                    )
                )
                : (
                    transaction.fee_bearer === 'merchant' &&
                    Number(transaction.amount) === purchase.totalPriceIDR
                )
        ) &&
        [
            'pending',
            'succeeded',
            'expired',
            'canceled',
            'failed',
        ].includes(String(transaction.status).toLowerCase())

    if (!valid) {
        throw new Error(
            'Fintar reconciliation response failed transaction validation'
        )
    }

    const status = String(transaction.status).toLowerCase()

    if (status === 'pending') {
        return {
            pending: true,
            locked: true,
        }
    }

    if (status === 'succeeded') {
        await processPaidPurchase(purchase, client)

        return {
            paid: true,
            locked: false,
        }
    }

    const localStatus = status === 'failed'
        ? 'failed'
        : 'expired'

    const released = await Purchase.updateOne(
        {
            _id: purchase._id,
            paymentMethod: 'qris',
            qrisActive: true,
            fintarTransactionId: purchase.fintarTransactionId,
            paymentStatus: {
                $in: ['pending', 'expired', 'failed'],
            },
            fintarExpiresAt: {
                $lte: new Date(),
            },
        },
        {
            $set: {
                paymentStatus: localStatus,
                qrisActive: false,
            },
        }
    )

    if (released.modifiedCount === 1) {
        console.log(
            `[QRIS RECOVERY] Released expired lock: ${purchase.transactionId} (${status})`
        )
        const expiredPurchase = await Purchase.findById(
            purchase._id
        )

        await updateQrisDmStatus(
            client,
            expiredPurchase || purchase,
            localStatus
        )

        return {
            expired: true,
            locked: false,
            status,
        }
    }

    const current = await Purchase.findById(purchase._id)

    if (current?.paymentStatus === 'paid') {
        await processPaidPurchase(current, client)

        return {
            paid: true,
            locked: false,
        }
    }

    if (current?.qrisActive === false) {
        return {
            alreadyReleased: true,
            locked: false,
        }
    }

    throw new Error(
        'QRIS lock state changed during reconciliation'
    )
}

async function reconcileExpiredQrisPurchases(client) {
    const cursor = Purchase.find({
        paymentMethod: 'qris',
        qrisActive: true,
        paymentStatus: {
            $in: ['pending', 'expired', 'failed'],
        },
        fintarTransactionId: {
            $type: 'string',
        },
        fintarExpiresAt: {
            $lte: new Date(),
        },
    }).cursor()

    let checked = 0
    let released = 0
    let paid = 0
    let failed = 0

    for await (const purchase of cursor) {
        checked++

        try {
            const result = await reconcileExpiredQrisPurchase(
                purchase,
                client
            )

            if (
                result.expired ||
                result.alreadyReleased
            ) {
                released++
            }

            if (result.paid) {
                paid++
            }
        } catch (error) {
            failed++

            console.error(
                '[QRIS RECOVERY] Reconciliation failed:',
                purchase.transactionId,
                error.message
            )
        }
    }

    if (released > 0 || paid > 0 || failed > 0) {
        console.log(
            `[QRIS RECOVERY] Checked: ${checked}, released: ${released}, paid: ${paid}, failed: ${failed}`
        )
    }

    return {
        checked,
        released,
        paid,
        failed,
    }
}

function validateEventPaymentStatus(eventType, paymentStatus) {
    const accepted = {
        'payment.paid': ['succeeded'],
        'payment.expired': ['expired', 'canceled'],
        'payment.failed': ['failed'],
    }

    const allowed = accepted[eventType]

    if (!allowed) {
        throw new Error(`Unsupported Fintar payment event: ${eventType}`)
    }

    if (paymentStatus !== null && !allowed.includes(paymentStatus)) {
        throw new Error(
            `Fintar event/status mismatch: ${eventType} with ${paymentStatus}`
        )
    }
}

async function processFintarWebhook(event, client) {
    if (
        !event ||
        typeof event.id !== 'string' ||
        !event.id.trim() ||
        typeof event.type !== 'string'
    ) {
        throw new Error('Invalid Fintar event')
    }

    if (!SUPPORTED_EVENTS.has(event.type)) {
        return {
            ignored: true,
            eventType: event.type,
        }
    }

    const payment = validatePaymentData(event.data)
    validateEventPaymentStatus(event.type, payment.status)

    const eventRecord = await createOrLoadEvent(
        event,
        payment
    )

    if (eventRecord.processingStatus === 'processed') {
        return { duplicate: true }
    }

    const claim = await claimEvent(event.id)

    if (claim.duplicate) {
        return { duplicate: true }
    }

    if (claim.inProgress) {
        throw new Error('Fintar event is already being processed')
    }

    const attemptId = claim.attemptId
    try {
        if (event.livemode !== true) {
            throw new Error('Rejected non-live Fintar event')
        }

        const licenseResult = await processLicenseTransferWebhook(
            event,
            payment,
            client
        )

        if (!licenseResult.matched) {
            const purchase = await findAndValidatePurchase(payment)
        
            const isPaid = event.type === 'payment.paid'
        
            if (isPaid) {
                await processPaidPurchase(purchase, client)
            } else if (
                event.type === 'payment.expired' ||
                event.type === 'payment.failed'
            ) {
                const expectedStatus =
                    event.type === 'payment.expired'
                        ? 'expired'
                        : 'failed'
            
                if (
                    payment.status &&
                    payment.status !== expectedStatus &&
                    !(expectedStatus === 'expired' && payment.status === 'canceled')
                ) {
                    throw new Error(
                        `Unexpected ${event.type} payment status: ${payment.status}`
                    )
                }
            
                const terminalUpdate = {
                    paymentStatus: expectedStatus,
                }
            
                await Purchase.updateOne(
                    {
                        _id: purchase._id,
                        paymentMethod: 'qris',
                        paymentStatus: 'pending',
                    },
                    {
                        $set: terminalUpdate,
                    }
                )
            
                const latest = await Purchase.findById(purchase._id)
            
                if (
                    !latest ||
                    ![
                        expectedStatus,
                        'paid',
                    ].includes(latest.paymentStatus)
                ) {
                    throw new Error(
                        'Unable to persist terminal payment state'
                    )
                }
            
                if (latest.paymentStatus === expectedStatus) {
                    await updateQrisDmStatus(
                        client,
                        latest,
                        expectedStatus
                    )
                }
            }
        }

        const marked = await FintarEvent.updateOne(
            {
                eventId: event.id,
                processingStatus: 'processing',
                processingAttemptId: attemptId,
            },
            {
                $set: {
                    processingStatus: 'processed',
                    processedAt: new Date(),
                    processingStartedAt: null,
                    processingAttemptId: null,
                    lastError: null,
                },
            }
        )

        if (marked.modifiedCount !== 1) {
            throw new Error(
                'Unable to persist Fintar event completion'
            )
        }

        return { processed: true }


    } catch (error) {
        await FintarEvent.updateOne(
            {
                eventId: event.id,
                processingStatus: 'processing',
                processingAttemptId: attemptId,
            },
            {
                $set: {
                    processingStatus: 'failed',
                    processingStartedAt: null,
                    processingAttemptId: null,
                    lastError: String(
                        error.message || error
                    ).slice(0, 1000),
                },
            }
        )

        throw error
    }
}

module.exports = {
    processFintarWebhook,
    reconcileExpiredQrisPurchase,
    reconcileExpiredQrisPurchases,
    validateEventPaymentStatus,
}