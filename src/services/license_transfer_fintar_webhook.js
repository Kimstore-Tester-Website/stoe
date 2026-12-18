
const mongoose = require('mongoose')

const ScriptAccess = require('../models/script_access')
const LicenseTransferPayment = require('../models/license_transfer_payment')
const { updateLicenseTransferQrisDmStatus } = require('./license_transfer_qris_dm_status')
const { logLicenseActivity } = require('./license_logs')
const { refreshBuyerLicensePanel } = require('./license_buyer_ui')

function validateLicensePayment(request, payment) {
    if (!request) {
        throw new Error('LICENSE QRIS payment not found')
    }

    if (
        request.paymentMethod !== 'qris' ||
        request.fintarExternalId !== payment.externalId ||
        request.fintarTransactionId !== payment.paymentRequestId
    ) {
        throw new Error('LICENSE Fintar transaction reference mismatch')
    }

    if (
        payment.currency !== 'IDR' ||
        payment.feeBearer !== 'customer' ||
        payment.net !== request.changePriceIDR ||
        payment.amount !== request.fintarBuyerAmountIDR ||
        payment.fee !== request.fintarFeeIDR ||
        payment.amount !== payment.net + payment.fee
    ) {
        throw new Error('LICENSE Fintar payment amount mismatch')
    }

    return true
}

async function findLicenseTransferPayment(payment) {
    const request = await LicenseTransferPayment.findOne({
        paymentMethod: 'qris',
        $or: [
            { fintarTransactionId: payment.paymentRequestId },
            { fintarExternalId: payment.externalId },
        ],
    })

    if (!request) {
        return null
    }

    validateLicensePayment(request, payment)

    return request
}

async function markPaidForManualReview(request, reason) {
    await LicenseTransferPayment.updateOne(
        {
            _id: request._id,
            paymentStatus: { $ne: 'paid' },
            applicationStatus: { $ne: 'applied' },
        },
        {
            $set: {
                paymentStatus: 'paid',
                paidAt: new Date(),
                applicationStatus: 'manual_review',
                manualReviewResolvedAt: null,
                manualReviewResolvedBy: null,
                manualReviewResolution: null,
                lastError: String(reason).slice(0, 1000),
                updatedAt: new Date(),
            },
        }
    )

    return {
        paid: true,
        applicationStatus: 'manual_review',
    }
}

async function processPaidLicenseChange(request, client) {
    if (
        request.paymentStatus === 'paid' &&
        request.applicationStatus === 'applied'
    ) {
        return {
            paid: true,
            applied: true,
            duplicate: true,
        }
    }

    if (
        request.paymentStatus === 'paid' &&
        request.applicationStatus === 'manual_review'
    ) {
        return {
            paid: true,
            manualReview: true,
            duplicate: true,
        }
    }

    const session = await mongoose.startSession()
    const now = new Date()
    let outcome = null

    try {
        await session.withTransaction(async () => {
            outcome = null

            const current = await LicenseTransferPayment.findById(
                request._id
            ).session(session)

            if (!current) {
                throw new Error('LICENSE payment record disappeared')
            }

            const currentAccess = await ScriptAccess.findOne({
                discordId: current.discordId,
                productId: current.productId,
            }).session(session)

            if (currentAccess?.licenseIdentity === current.newLicenseIdentity) {
                const alreadyFulfilled = await LicenseTransferPayment.updateOne(
                    {
                        _id: current._id,
                        paymentStatus: { $ne: 'paid' },
                        applicationStatus: { $ne: 'applied' },
                    },
                    {
                        $set: {
                            paymentStatus: 'paid',
                            paidAt: now,
                            applicationStatus: 'applied',
                            appliedAt: now,
                            activeRequestKey: null,
                            manualReviewResolvedAt: null,
                            manualReviewResolvedBy: null,
                            manualReviewResolution: null,
                            lastError: null,
                            updatedAt: now,
                        },
                    },
                    { session }
                )

                if (alreadyFulfilled.modifiedCount === 1) {
                    outcome = {
                        paid: true,
                        applied: true,
                        latePaymentAlreadyFulfilled: true,
                    }
                    return
                }
            }

            const activeRequestKey =
                `${current.discordId}:${current.productId}`

            const newerActiveRequest = await LicenseTransferPayment.findOne({
                _id: { $ne: current._id },
                discordId: current.discordId,
                productId: current.productId,
                activeRequestKey,
                paymentStatus: 'pending',
                applicationStatus: 'pending',
            }).session(session)

            const ownerResolvedLatePayment =
                ['manual_review', 'failed'].includes(current.applicationStatus) &&
                Boolean(current.manualReviewResolvedAt) &&
                ['pending', 'expired', 'failed'].includes(current.paymentStatus)

            const latePaymentWithNewerRequest =
                ['expired', 'failed'].includes(current.paymentStatus) &&
                Boolean(newerActiveRequest)

            if (ownerResolvedLatePayment || latePaymentWithNewerRequest) {
                const reopened = await LicenseTransferPayment.updateOne(
                    {
                        _id: current._id,
                        paymentStatus: current.paymentStatus,
                        applicationStatus: current.applicationStatus,
                        manualReviewResolvedAt: current.manualReviewResolvedAt || null,
                    },
                    {
                        $set: {
                            paymentStatus: 'paid',
                            paidAt: now,
                            applicationStatus: 'manual_review',
                            manualReviewResolvedAt: null,
                            manualReviewResolvedBy: null,
                            manualReviewResolution: null,
                            lastError: 'Fintar confirmed a late payment while the LICENSE request had already been closed or superseded. Owner review is required.',
                            updatedAt: now,
                        },
                    },
                    { session }
                )

                if (reopened.modifiedCount === 1) {
                    let displaced = null

                    if (newerActiveRequest) {
                        displaced = await LicenseTransferPayment.findOneAndUpdate(
                            {
                                _id: newerActiveRequest._id,
                                activeRequestKey,
                                paymentStatus: 'pending',
                                applicationStatus: 'pending',
                            },
                            {
                                $set: {
                                    applicationStatus: 'manual_review',
                                    activeRequestKey: null,
                                    manualReviewResolvedAt: null,
                                    manualReviewResolvedBy: null,
                                    manualReviewResolution: null,
                                    lastError: 'An earlier QRIS payment was confirmed late. This newer request is paused for Owner review.',
                                    updatedAt: now,
                                },
                            },
                            {
                                new: true,
                                session,
                            }
                        )
                    }

                    outcome = {
                        paid: true,
                        manualReview: true,
                        reason: ownerResolvedLatePayment
                            ? 'late_payment_after_owner_resolution'
                            : 'late_payment_with_newer_request',
                        displacedRequestId: displaced?._id || null,
                    }
                    return
                }
            }

            if (
                current.paymentStatus === 'paid' &&
                current.applicationStatus === 'applied'
            ) {
                outcome = {
                    paid: true,
                    applied: true,
                    duplicate: true,
                }
                return
            }

            if (
                current.paymentStatus === 'paid' &&
                current.applicationStatus === 'manual_review'
            ) {
                outcome = {
                    paid: true,
                    manualReview: true,
                    duplicate: true,
                }
                return
            }

            if (
                current.paymentMethod !== 'qris' ||
                current.fintarTransactionId !== request.fintarTransactionId ||
                current.fintarExternalId !== request.fintarExternalId
            ) {
                throw new Error('LICENSE payment reference changed')
            }

            const updatedAccess = await ScriptAccess.findOneAndUpdate(
                {
                    discordId: current.discordId,
                    productId: current.productId,
                    licenseIdentity: current.oldLicenseIdentity,
                },
                {
                    $set: {
                        licenseIdentity: current.newLicenseIdentity,
                        licenseIdentity: current.newLicenseIdentity,
                        lastChangedAt: now,
                        updatedAt: now,
                    },
                },
                {
                    new: true,
                    session,
                }
            )

            if (!updatedAccess) {
                await LicenseTransferPayment.updateOne(
                    {
                        _id: current._id,
                        paymentStatus: { $ne: 'paid' },
                    },
                    {
                        $set: {
                            paymentStatus: 'paid',
                            paidAt: now,
                            applicationStatus: 'manual_review',
                            manualReviewResolvedAt: null,
                            manualReviewResolvedBy: null,
                            manualReviewResolution: null,
                            lastError:
                                'Payment succeeded, but the original LICENSE binding was no longer active. Owner review is required.',
                            updatedAt: now,
                        },
                    },
                    { session }
                )

                outcome = {
                    paid: true,
                    manualReview: true,
                    reason: 'original_binding_changed',
                }
                return
            }

            const completed = await LicenseTransferPayment.updateOne(
                {
                    _id: current._id,
                    paymentStatus: { $ne: 'paid' },
                    applicationStatus: {
                        $in: ['pending', 'manual_review'],
                    },
                    manualReviewResolvedAt: null,
                },
                {
                    $set: {
                        paymentStatus: 'paid',
                        paidAt: now,
                        applicationStatus: 'applied',
                        appliedAt: now,
                        activeRequestKey: null,
                        lastError: null,
                        updatedAt: now,
                    },
                },
                { session }
            )

            if (completed.modifiedCount !== 1) {
                throw new Error(
                    'Unable to persist LICENSE payment completion'
                )
            }

            outcome = {
                paid: true,
                applied: true,
                discordId: current.discordId,
                productId: current.productId,
                transactionId: current.transactionId,
                changedAt: now,
            }
        })

        if (!outcome) {
            throw new Error('LICENSE payment processing returned no result')
        }

        if (outcome.displacedRequestId) {
            const displaced = await LicenseTransferPayment.findById(
                outcome.displacedRequestId
            )

            if (displaced) {
                await updateLicenseTransferQrisDmStatus(client, displaced)
                await logLicenseActivity(client, {
                    action: 'REQUEST PAUSED',
                    actorType: 'System',
                    discordId: displaced.discordId,
                    productId: displaced.productId,
                    licenseIdentity: displaced.newLicenseIdentity,
                    paymentMethod: displaced.paymentMethod.toUpperCase(),
                    taxRate: displaced.taxRate,
                    changePriceIDR: displaced.changePriceIDR,
                    status: 'MANUAL REVIEW',
                    reason: 'An earlier QRIS payment was confirmed after Owner review.',
                })
            }
        }

        return outcome
    } catch (error) {
        if (error?.code === 11000) {
            return markPaidForManualReview(
                request,
                'Payment succeeded, but the requested LICENSE is already registered for this Script Product. Owner review is required.'
            )
        }

        throw error
    } finally {
        await session.endSession()
    }
}

async function processLicenseTransferWebhook(event, payment, client) {
    const request = await findLicenseTransferPayment(payment)

    if (!request) {
        return {
            matched: false,
        }
    }

    if (event.livemode !== true) {
        throw new Error('Rejected non-live LICENSE Fintar event')
    }

    const expectedStatuses = {
        'payment.paid': ['succeeded'],
        'payment.expired': ['expired', 'canceled'],
        'payment.failed': ['failed'],
    }

    const allowedStatuses = expectedStatuses[event.type]

    if (
        !allowedStatuses ||
        (payment.status && !allowedStatuses.includes(payment.status))
    ) {
        throw new Error(
            `LICENSE Fintar event/status mismatch: ${event.type} with ${payment.status}`
        )
    }

    const isPaid = event.type === 'payment.paid'

    if (isPaid) {
        const result = await processPaidLicenseChange(request, client)
        const latest = await LicenseTransferPayment.findById(request._id)
        await updateLicenseTransferQrisDmStatus(client, latest || request)
        if (result.applied) {
            const guildId = client?.guilds?.cache?.first()?.id
            await refreshBuyerLicensePanel(client, guildId)
        }
        if (!result.duplicate) await logLicenseActivity(client, {
            action: 'CHANGE',
            actorType: 'System',
            discordId: request.discordId,
            productId: request.productId,
            licenseIdentity: request.newLicenseIdentity,
            paymentMethod: 'QRIS',
            taxRate: request.taxRate,
            changePriceIDR: request.changePriceIDR,
            status: result.applied
                ? 'APPLIED'
                : result.manualReview
                    ? 'MANUAL REVIEW'
                    : 'PAID',
            reason: result.reason || latest?.lastError || null,
        })

        return {
            matched: true,
            ...result,
        }
    }

    if (
        event.type !== 'payment.expired' &&
        event.type !== 'payment.failed'
    ) {
        throw new Error('Unsupported LICENSE payment event')
    }

    const expectedStatus = event.type === 'payment.expired'
        ? 'expired'
        : 'failed'

    if (
        payment.status &&
        payment.status !== expectedStatus &&
        !(expectedStatus === 'expired' && payment.status === 'canceled')
    ) {
        throw new Error(
            `Unexpected LICENSE ${event.type} payment status: ${payment.status}`
        )
    }

    const terminal = await LicenseTransferPayment.updateOne(
        {
            _id: request._id,
            paymentStatus: 'pending',
            applicationStatus: { $in: ['pending', 'manual_review'] },
        },
        {
            $set: {
                paymentStatus: expectedStatus,
                applicationStatus: 'failed',
                activeRequestKey: null,
                lastError: null,
                updatedAt: new Date(),
            },
        }
    )

    const latest = await LicenseTransferPayment.findById(request._id)

    if (!latest) {
        throw new Error('LICENSE payment record disappeared')
    }

    if (
        terminal.modifiedCount !== 1 &&
        latest.paymentStatus !== 'paid' &&
        !['expired', 'failed'].includes(latest.paymentStatus)
    ) {
        throw new Error('Unable to persist LICENSE terminal payment state')
    }

    await updateLicenseTransferQrisDmStatus(client, latest)
    if (terminal.modifiedCount === 1) {
        await logLicenseActivity(client, {
        action: latest.paymentStatus === 'expired' ? 'PAYMENT EXPIRED' : 'PAYMENT FAILED',
        actorType: 'System',
        discordId: latest.discordId,
        productId: latest.productId,
        licenseIdentity: latest.newLicenseIdentity,
        paymentMethod: 'QRIS',
        taxRate: latest.taxRate,
        changePriceIDR: latest.changePriceIDR,
        status: latest.paymentStatus.toUpperCase(),
        })
    }

    return {
        matched: true,
        expired: latest.paymentStatus === 'expired',
        failed: latest.paymentStatus === 'failed',
        paid: latest.paymentStatus === 'paid',
    }
}

module.exports = {
    findLicenseTransferPayment,
    processLicenseTransferWebhook,
}
