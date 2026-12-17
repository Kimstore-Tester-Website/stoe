
const mongoose = require('mongoose')

const fintarEventSchema = new mongoose.Schema({
    eventId: {
        type: String,
        required: true,
        immutable: true,
    },

    eventType: {
        type: String,
        required: true,
        immutable: true,
    },

    paymentRequestId: {
        type: String,
        default: null,
        immutable: true,
    },

    externalId: {
        type: String,
        default: null,
        immutable: true,
    },

    amount: {
        type: Number,
        default: null,
        immutable: true,
    },

    currency: {
        type: String,
        default: null,
        immutable: true,
    },

    livemode: {
        type: Boolean,
        required: true,
        immutable: true,
    },

    processingStatus: {
        type: String,
        enum: ['pending', 'processing', 'processed', 'failed'],
        default: 'pending',
    },  

    processingStartedAt: {
        type: Date,
        default: null,
    },

    processingAttemptId: {
        type: String,
        default: null,
    },
    
    lastError: {
        type: String,
        default: null,
    },

    receivedAt: {
        type: Date,
        default: Date.now,
        immutable: true,
    },

    processedAt: {
        type: Date,
        default: null,
    },
}, {
    timestamps: true,
    versionKey: false,
    collection: 'fintar_events',
})

fintarEventSchema.index(
    { eventId: 1 },
    {
        unique: true,
        name: 'uniq_fintar_event_id'
    }
)

module.exports = mongoose.model('FintarEvent', fintarEventSchema)
