
const mongoose = require('mongoose')

const licenseTransferPaymentSchema = new mongoose.Schema({
    transactionId: {
        type: String,
        required: true,
        immutable: true,
        trim: true,
    },

    discordId: {
        type: String,
        required: true,
        immutable: true,
        trim: true,
    },

    productId: {
        type: String,
        required: true,
        immutable: true,
        lowercase: true,
        trim: true,
    },

    activeRequestKey: {
        type: String,
        default: null,
    },

    oldLicenseIdentity: {
        type: String,
        required: true,
        immutable: true,
        match: /^[0-9a-f]{64}$/,
    },

    newLicenseIdentity: {
        type: String,
        required: true,
        immutable: true,
        match: /^[0-9a-f]{64}$/,
    },

    originalPurchasePriceIDR: {
        type: Number,
        required: true,
        immutable: true,
        min: 1,
    },

    taxRate: {
        type: Number,
        required: true,
        immutable: true,
        default: 0.3,
        min: 0,
        max: 1,
    },

    changePriceIDR: {
        type: Number,
        required: true,
        immutable: true,
        min: 1,
    },

    paymentMethod: {
        type: String,
        required: true,
        enum: ['lock', 'qris'],
        immutable: true,
    },

    paymentStatus: {
        type: String,
        enum: ['pending', 'paid', 'expired', 'failed'],
        default: 'pending',
    },

    applicationStatus: {
        type: String,
        enum: [
            'pending',
            'processing',
            'applied',
            'failed',
            'manual_review',
        ],
        default: 'pending',
    },

    paidAt: {
        type: Date,
        default: null,
    },

    appliedAt: {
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
        immutable: true,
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

    fintarBuyerAmountIDR: {
        type: Number,
        default: null,
    },

    fintarFeeIDR: {
        type: Number,
        default: null,
    },

    fintarExpiresAt: {
        type: Date,
        default: null,
    },

    fintarLastReconciledAt: {
        type: Date,
        default: null,
    },

    fintarTerminalCheckedAt: {
        type: Date,
        default: null,
    },

    fintarQrString: {
        type: String,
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
        maxlength: 1000,
    },

    qrisDmLastStatus: {
        type: String,
        default: null,
    },

    balanceTransactionId: {
        type: String,
        default: null,
    },

    manualReviewResolvedAt: {
        type: Date,
        default: null,
    },

    manualReviewResolvedBy: {
        type: String,
        default: null,
    },

    manualReviewResolution: {
        type: String,
        default: null,
        maxlength: 300,
    },

    lastError: {
        type: String,
        default: null,
        maxlength: 1000,
    },

    createdAt: {
        type: Date,
        default: Date.now,
        immutable: true,
    },

    updatedAt: {
        type: Date,
        default: Date.now,
    },
}, {
    versionKey: false,
    collection: 'license_transfer_payments',
})

licenseTransferPaymentSchema.index(
    { activeRequestKey: 1 },
    {
        unique: true,
        name: 'uniq_active_license_transfer_request',
        partialFilterExpression: {
            activeRequestKey: { $type: 'string' },
        },
    }
)

licenseTransferPaymentSchema.index(
    { transactionId: 1 },
    {
        unique: true,
        name: 'uniq_license_transfer_transaction',
    }
)

licenseTransferPaymentSchema.index(
    { fintarExternalId: 1 },
    {
        unique: true,
        name: 'uniq_license_transfer_fintar_external',
        partialFilterExpression: {
            fintarExternalId: { $type: 'string' },
        },
    }
)

licenseTransferPaymentSchema.index(
    { fintarTransactionId: 1 },
    {
        unique: true,
        name: 'uniq_license_transfer_fintar_transaction',
        partialFilterExpression: {
            fintarTransactionId: { $type: 'string' },
        },
    }
)

licenseTransferPaymentSchema.index(
    { fintarIdempotencyKey: 1 },
    {
        unique: true,
        name: 'uniq_license_transfer_fintar_idempotency',
        partialFilterExpression: {
            fintarIdempotencyKey: { $type: 'string' },
        },
    }
)

licenseTransferPaymentSchema.index(
    { discordId: 1, productId: 1, createdAt: -1 },
    {
        name: 'idx_license_transfer_buyer_product',
    }
)


licenseTransferPaymentSchema.index(
    {
        paymentMethod: 1,
        paymentStatus: 1,
        fintarExpiresAt: 1,
        fintarTerminalCheckedAt: 1,
        fintarLastReconciledAt: 1,
    },
    {
        name: 'idx_license_transfer_qris_reconciliation',
    }
)

licenseTransferPaymentSchema.pre('save', function (next) {
    this.updatedAt = new Date()
    next()
})

module.exports = mongoose.model(
    'LicenseTransferPayment',
    licenseTransferPaymentSchema
)
