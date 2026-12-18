
const HwidChangePayment = require('../models/hwid_change_payment')
const { updateHwidQrisDmStatus } = require('./hwid_qris_dm_status')
const { logHwidActivity } = require('./hwid_logs')
const fintar = require('./fintar')
const {
    processHwidChangeWebhook,
} = require('./hwid_fintar_webhook')

async function reconcileExpiredHwidChangeQrisPayment(request, client) {
    if (
        !request ||
        request.paymentMethod !== 'qris' ||
        !request.fintarTransactionId ||
        !request.fintarExternalId ||
        !request.fintarExpiresAt ||
        new Date(request.fintarExpiresAt).getTime() > Date.now()
    ) {
        return {
            skipped: true,
            reason: 'not_eligible',
        }
    }

    if (request.paymentStatus === 'paid') {
        return {
            skipped: true,
            reason: 'already_paid',
        }
    }

    if (request.fintarTerminalCheckedAt) {
        return {
            skipped: true,
            reason: 'provider_terminal_status_already_checked',
        }
    }

    const checkedAt = new Date()

    await HwidChangePayment.updateOne(
        { _id: request._id },
        { $set: { fintarLastReconciledAt: checkedAt } }
    )

    const transaction = await fintar.getTransaction(
        request.fintarTransactionId
    )

    const status = String(transaction?.status || '').toLowerCase()

    const valid =
        transaction &&
        transaction.id === request.fintarTransactionId &&
        transaction.external_id === request.fintarExternalId &&
        transaction.livemode === true &&
        transaction.payment_method === 'qris' &&
        String(transaction.currency).toUpperCase() === 'IDR' &&
        transaction.fee_bearer === 'customer' &&
        Number.isSafeInteger(Number(transaction.amount)) &&
        Number.isSafeInteger(Number(transaction.fee)) &&
        Number.isSafeInteger(Number(transaction.net)) &&
        Number(transaction.fee) >= 0 &&
        Number(transaction.net) > 0 &&
        Number(transaction.amount) ===
            Number(transaction.fee) + Number(transaction.net) &&
        Number(transaction.net) === request.changePriceIDR &&
        Number(transaction.amount) === request.fintarBuyerAmountIDR &&
        Number(transaction.fee) === request.fintarFeeIDR &&
        [
            'pending',
            'succeeded',
            'expired',
            'canceled',
            'failed',
        ].includes(status)

    if (!valid) {
        throw new Error(
            'Fintar HWID reconciliation response failed validation'
        )
    }

    if (status === 'pending') {
        return {
            pending: true,
            locked: true,
        }
    }

    if (status === 'canceled') {
        const released = await HwidChangePayment.updateOne(
            {
                _id: request._id,
                paymentStatus: { $in: ['pending', 'expired', 'failed'] },
                applicationStatus: { $in: ['pending', 'manual_review'] },
            },
            {
                $set: {
                    paymentStatus: 'expired',
                    applicationStatus: 'failed',
                    activeRequestKey: null,
                    lastError: null,
                    fintarTerminalCheckedAt: checkedAt,
                    updatedAt: checkedAt,
                },
            }
        )

        await HwidChangePayment.updateOne(
            { _id: request._id, fintarTerminalCheckedAt: null },
            { $set: { fintarTerminalCheckedAt: checkedAt } }
        )

        if (released.modifiedCount === 1) {
            const latest = await HwidChangePayment.findById(request._id)
            await updateHwidQrisDmStatus(client, latest || request)
            await logHwidActivity(client, {
                action: 'PAYMENT EXPIRED',
                actorType: 'System',
                discordId: request.discordId,
                productId: request.productId,
                hwid: request.newHwidNormalized,
                paymentMethod: 'QRIS',
                taxRate: request.taxRate,
                changePriceIDR: request.changePriceIDR,
                status: 'EXPIRED',
                reason: 'Fintar transaction canceled',
            })
        }

        return {
            expired: released.modifiedCount === 1,
            locked: false,
            status,
        }
    }

    const eventType = status === 'succeeded'
        ? 'payment.paid'
        : status === 'failed'
            ? 'payment.failed'
            : 'payment.expired'

    const result = await processHwidChangeWebhook(
        {
            livemode: true,
            type: eventType,
        },
        {
            paymentRequestId: transaction.id,
            externalId: transaction.external_id,
            amount: Number(transaction.amount),
            fee: Number(transaction.fee),
            net: Number(transaction.net),
            feeBearer: transaction.fee_bearer,
            currency: String(transaction.currency).toUpperCase(),
            status,
        },
        client
    )

    if (!result.matched) {
        throw new Error('HWID payment could not be matched during reconciliation')
    }

    if (status === 'expired' || status === 'failed') {
        await HwidChangePayment.updateOne(
            { _id: request._id },
            { $set: { fintarTerminalCheckedAt: checkedAt } }
        )
    }

    return {
        ...result,
        locked: false,
        status,
    }
}


async function reconcileHwidQrisDmStatuses(client) {
    const cursor = HwidChangePayment.find({
        paymentMethod: 'qris',
        paymentStatus: { $in: ['pending', 'paid', 'expired', 'failed'] },
        qrisDmChannelId: { $type: 'string' },
        qrisDmMessageId: { $type: 'string' },
        $or: [
            {
                paymentStatus: 'pending',
                applicationStatus: 'manual_review',
                manualReviewResolvedAt: null,
                qrisDmLastStatus: { $ne: 'manual_review_pending' },
            },
            {
                paymentStatus: 'paid',
                applicationStatus: 'applied',
                qrisDmLastStatus: { $ne: 'success' },
            },
            {
                paymentStatus: 'paid',
                applicationStatus: 'manual_review',
                manualReviewResolvedAt: null,
                qrisDmLastStatus: { $ne: 'manual_review' },
            },
            {
                paymentStatus: 'paid',
                applicationStatus: 'manual_review',
                manualReviewResolvedAt: { $ne: null },
                qrisDmLastStatus: { $ne: 'resolved' },
            },
            {
                paymentStatus: 'paid',
                applicationStatus: { $nin: ['applied', 'manual_review'] },
                qrisDmLastStatus: { $ne: 'processing' },
            },
            {
                paymentStatus: 'expired',
                qrisDmLastStatus: { $ne: 'expired' },
            },
            {
                paymentStatus: 'failed',
                qrisDmLastStatus: { $ne: 'failed' },
            },
        ],
    }).cursor()

    let checked = 0
    let updated = 0

    for await (const request of cursor) {
        checked++

        if (await updateHwidQrisDmStatus(client, request)) {
            updated++
        }
    }

    if (updated > 0) {
        console.log(
            `[HWID QRIS DM RECOVERY] Checked: ${checked}, updated: ${updated}`
        )
    }

    return { checked, updated }
}

async function reconcileExpiredHwidChangeQrisPayments(client) {
    const cursor = HwidChangePayment.find({
        paymentMethod: 'qris',
        paymentStatus: {
            $in: ['pending', 'expired', 'failed'],
        },
        fintarTransactionId: {
            $type: 'string',
        },
        fintarExpiresAt: {
            $lte: new Date(),
        },
        fintarTerminalCheckedAt: null,
        $or: [
            { fintarLastReconciledAt: null },
            {
                fintarLastReconciledAt: {
                    $lte: new Date(Date.now() - 30000),
                },
            },
        ],
    }).cursor()

    let checked = 0
    let paid = 0
    let expired = 0
    let pending = 0
    let failed = 0

    for await (const request of cursor) {
        checked++

        try {
            const result =
                await reconcileExpiredHwidChangeQrisPayment(request, client)

            if (result.paid || result.applied) {
                paid++
            }

            if (result.expired || result.failed) {
                expired++
            }

            if (result.pending) {
                pending++
            }
        } catch (error) {
            failed++

            console.error(
                '[HWID QRIS RECOVERY] Reconciliation failed:',
                request.transactionId,
                error.message
            )
        }
    }

    if (paid > 0 || expired > 0 || failed > 0) {
        console.log(
            `[HWID QRIS RECOVERY] Checked: ${checked}, paid: ${paid}, expired: ${expired}, pending: ${pending}, failed: ${failed}`
        )
    }

    return {
        checked,
        paid,
        expired,
        pending,
        failed,
    }
}

module.exports = {
    reconcileExpiredHwidChangeQrisPayment,
    reconcileExpiredHwidChangeQrisPayments,
    reconcileHwidQrisDmStatuses,
}
