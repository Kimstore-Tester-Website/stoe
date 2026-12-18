
const mongoose = require('mongoose')

const HwidEntitlement = require('../models/hwid_entitlement')
const ScriptAccess = require('../models/script_access')

const {
    HwidError,
    normalizeHwid,
    getBuyerScriptContext,
    assertNoUnresolvedManualReview,
} = require('./hwid')

function getDuplicateIndex(error) {
    const message = String(error?.message || '')

    if (message.includes('uniq_hwid_entitlement_discord')) {
        return 'entitlement'
    }

    if (message.includes('uniq_script_access_discord_product')) {
        return 'access'
    }

    if (message.includes('uniq_script_hwid_per_product')) {
        return 'hwid'
    }

    return null
}

async function addFreeHwid({
    discordId,
    productId,
    member,
    hwid,
}) {
    const normalizedHwid = normalizeHwid(hwid)

    await assertNoUnresolvedManualReview(discordId, productId)

    const context = await getBuyerScriptContext(
        discordId,
        productId,
        member
    )

    for (let attempt = 1; attempt <= 3; attempt++) {
        const session = await mongoose.startSession()
        let outcome = null

        try {
            await session.withTransaction(async () => {
                outcome = null

                const existingAccess = await ScriptAccess.findOne({
                    discordId: context.discordId,
                    productId: context.product.productId,
                }).session(session)

                if (existingAccess?.hwidNormalized) {
                    outcome = {
                        error: 'SCRIPT_ACCESS_ALREADY_EXISTS',
                    }
                    return
                }

                await HwidEntitlement.findOneAndUpdate(
                    {
                        discordId: context.discordId,
                    },
                    {
                        $setOnInsert: {
                            discordId: context.discordId,
                            freeAddUsed: false,
                            freeAddUsedAt: null,
                            createdAt: new Date(),
                        },
                        $set: {
                            updatedAt: new Date(),
                        },
                    },
                    {
                        upsert: true,
                        new: true,
                        session,
                        setDefaultsOnInsert: true,
                    }
                )

                const entitlement = await HwidEntitlement.findOneAndUpdate(
                    {
                        discordId: context.discordId,
                        freeAddUsed: false,
                    },
                    {
                        $set: {
                            freeAddUsed: true,
                            freeAddUsedAt: new Date(),
                            updatedAt: new Date(),
                        },
                    },
                    {
                        new: true,
                        session,
                    }
                )

                if (!entitlement) {
                    outcome = {
                        error: 'FREE_ADD_ALREADY_USED',
                    }
                    return
                }

                const boundAt = new Date()

                if (existingAccess) {
                    const restored = await ScriptAccess.findOneAndUpdate(
                        {
                            _id: existingAccess._id,
                            discordId: context.discordId,
                            productId: context.product.productId,
                            hwidNormalized: null,
                        },
                        {
                            $set: {
                                hwid: normalizedHwid,
                                hwidNormalized: normalizedHwid,
                                boundAt,
                                lastChangedAt: null,
                                updatedAt: boundAt,
                            },
                        },
                        {
                            new: true,
                            session,
                        }
                    )

                    if (!restored) {
                        throw new HwidError(
                            'SCRIPT_ACCESS_ALREADY_EXISTS',
                            'An active HWID binding appeared during this Free Add request.'
                        )
                    }
                } else {
                    await ScriptAccess.create(
                        [{
                            discordId: context.discordId,
                            productId: context.product.productId,
                            hwid: normalizedHwid,
                            hwidNormalized: normalizedHwid,
                            originalPurchasePriceIDR:
                                context.originalPurchase.priceIDR,
                            originalPurchaseTransactionId:
                                context.originalPurchase.transactionId,
                            originalPurchaseAt:
                                context.originalPurchase.purchasedAt,
                            boundAt,
                            lastChangedAt: null,
                        }],
                        {
                            session,
                        }
                    )
                }

                outcome = {
                    success: true,
                    discordId: context.discordId,
                    productId: context.product.productId,
                    originalPurchasePriceIDR:
                        context.originalPurchase.priceIDR,
                    originalPurchaseTransactionId:
                        context.originalPurchase.transactionId,
                    boundAt,
                }
            })

            if (!outcome) {
                throw new HwidError(
                    'FREE_ADD_FAILED',
                    'Free Add could not be completed.'
                )
            }

            if (outcome.error) {
                const messages = {
                    SCRIPT_ACCESS_ALREADY_EXISTS:
                        'An access record already exists for this Script Product.',
                    FREE_ADD_ALREADY_USED:
                        'Your lifetime Free Add has already been used.',
                }

                throw new HwidError(
                    outcome.error,
                    messages[outcome.error]
                )
            }

            return outcome
        } catch (error) {
            if (error instanceof HwidError) {
                throw error
            }

            if (error?.code === 11000) {
                const duplicateIndex = getDuplicateIndex(error)

                if (duplicateIndex === 'entitlement' && attempt < 3) {
                    continue
                }

                if (duplicateIndex === 'access') {
                    throw new HwidError(
                        'SCRIPT_ACCESS_ALREADY_EXISTS',
                        'An access record already exists for this Script Product.'
                    )
                }

                if (duplicateIndex === 'hwid') {
                    throw new HwidError(
                        'HWID_ALREADY_REGISTERED',
                        'This HWID is already registered for this Script Product.'
                    )
                }

                throw new HwidError(
                    'FREE_ADD_CONFLICT',
                    'A conflicting Free Add request was detected. Please try again.'
                )
            }

            throw error
        } finally {
            await session.endSession()
        }
    }

    throw new HwidError(
        'FREE_ADD_CONFLICT',
        'Free Add could not be completed because of concurrent requests. Please try again.'
    )
}

module.exports = {
    addFreeHwid,
}
