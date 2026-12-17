const mongoose = require('mongoose')

const panelStateSchema = new mongoose.Schema({
    guildId: {
        type: String,
        required: true,
    },
    kind: {
        type: String,
        required: true,
        default: 'control',
    },
    channelId: {
        type: String,
        default: null,
    },
    messageId: {
        type: String,
        default: null,
    },
    query: {
        type: mongoose.Schema.Types.Mixed,
        default: null,
    },
    updatedAt: {
        type: Date,
        default: Date.now,
    }
})

panelStateSchema.index({ guildId: 1, kind: 1 }, { unique: true })

module.exports = mongoose.model('PanelState', panelStateSchema)
