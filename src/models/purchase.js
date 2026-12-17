const mongoose = require('mongoose')

const purchaseSchema = new mongoose.Schema({
    transactionId: {
        type: String,
        required: true,
        immutable: true,
    },

    discordId: {
        type: String,
        required: true,
        immutable: true,
    },

    growId: {
        type: String,
        required: true,
        immutable: true,
    },

    productId: {
        type: String,
        required: true,
        immutable: true,
    },

    productName: {
        type: String,
        required: true,
        immutable: true,
    },

    quantity: {
        type: Number,
        required: true,
        immutable: true,
    },

    totalPrice: {
        type: Number,
        required: true,
        immutable: true,
    },

    totalPriceIDR: {
        type: Number,
        required: true,
        immutable: true,
    },

    fintarBuyerAmountIDR: {
        type: Number,
        default: null,
    },

    fintarFeeIDR: {
        type: Number,
        default: null,
    },

    isScript: {
        type: Boolean,
        default: false,
        immutable: true,
    },

    stockItems: {
        type: [String],
        default: [],
    },

    buyerRoleIds: {
        type: [String],
        default: [],
        immutable: true,
    },

    scriptChannelId: {
        type: String,
        default: null,
        immutable: true,
    },

    paymentMethod: {
        type: String,
        enum: ['lock', 'qris'],
        default: 'lock',
        immutable: true,
    },

    paymentStatus: {
        type: String,
        enum: ['pending', 'paid', 'expired', 'failed'],
        default: 'paid',
    },

    qrisActive: {
        type: Boolean,
        default: false,
    },

    paymentPaidAt: {
        type: Date,
        default: null,
    },

    fintarTransactionId: {
        type: String,
        default: null,
    },

    fintarExternalId: {
        type: String,
        default: null,
    },

    fintarIdempotencyKey: {
        type: String,
        default: null,
        immutable: true,
    },

    fintarRequestBody: {
        type: String,
        default: null,
        immutable: true,
    },

    fintarQrString: {
        type: String,
        default: null,
    },

    fintarExpiresAt: {
        type: Date,
        default: null,
    },

    qrisDmChannelId: {
        type: String,
        default: null,
    },

    qrisDmMessageId: {
        type: String,
        default: null,
    },

    qrisDmClaimedAt: {
        type: Date,
        default: null,
    },

    qrisDmAttemptId: {
        type: String,
        default: null,
    },

    qrisDmLastError: {
        type: String,
        default: null,
    },

    qrisDmEditAttemptId: {
        type: String,
        default: null,
    },

    qrisDmEditClaimedAt: {
        type: Date,
        default: null,
    },

    qrisDmEditPending: {
        type: Boolean,
        default: false,
    },

    qrisCompensationBuyerNoticeState: {
        type: String,
        enum: ['pending', 'sending', 'sent', 'unknown'],
        default: 'pending',
    },

    qrisCompensationBackupNoticeState: {
        type: String,
        enum: ['pending', 'sending', 'sent', 'unknown'],
        default: 'pending',
    },

    paymentInstructions: {
        title: {
            type: String,
            default: null,
        },
        steps: {
            type: [String],
            default: [],
        },
    },

    fulfillmentStatus: {
        type: String,
        enum: [
            'pending',
            'delivering',
            'delivered',
            'delivery_failed',
            'manual_review',
            'compensated',
            'refunded'
        ],
        default: 'pending',
    },

    deliveryMessageIds: {
        type: [String],
        default: [],
    },

    deliveryStartedAt: {
        type: Date,
        default: null,
    },

    deliveryClaimedAt: {
        type: Date,
        default: null,
    },

    deliveredAt: {
        type: Date,
        default: null,
    },

    compensationWL: {
        type: Number,
        default: 0,
    },

    compensationTransactionId: {
        type: String,
        default: null,
    },

    compensatedAt: {
        type: Date,
        default: null,
    },

    purchaseLogState: {
        type: String,
        enum: ['pending', 'sending', 'sent', 'unknown'],
        default: 'pending',
    },

    purchaseLogSentAt: {
        type: Date,
        default: null,
    },

    purchaseLogMessageId: {
        type: String,
        default: null,
    },

    purchaseLogLastError: {
        type: String,
        default: null,
    },

    lastDeliveryError: {
        type: String,
        default: null,
    },

    reviewLog: {
        type: [
            {
                action: {
                    type: String,
                    required: true,
                },

                byDiscordId: {
                    type: String,
                    default: '',
                },

                note: {
                    type: String,
                    default: '',
                },

                at: {
                    type: Date,
                    default: Date.now,
                },
            }
        ],
        default: [],
    },

}, {
    timestamps: true,
    versionKey: false,
    collection: 'purchases',
})

purchaseSchema.index(
    { transactionId: 1 },
    {
        unique: true,
        name: 'uniq_purchase_transaction_id'
    }
)

purchaseSchema.index(
    { fintarTransactionId: 1 },
    {
        unique: true,
        partialFilterExpression: {
            fintarTransactionId: { $type: 'string' }
        },
        name: 'uniq_fintar_transaction_id'
    }
)

purchaseSchema.index(
    { discordId: 1 },
    {
        unique: true,
        partialFilterExpression: {
            qrisActive: true,
        },
        name: 'uniq_qris_active_per_discord',
    }
)

module.exports = mongoose.model('Purchase', purchaseSchema)