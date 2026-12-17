const { ActionRowBuilder, MessageFlags } = require('discord.js')

function resetSelectMessage(interaction) {
    const message = interaction.message

    if (!message || message.flags?.has(MessageFlags.Ephemeral)) {
        return Promise.resolve()
    }

    return message.edit({
        components: message.components.map(row =>
            ActionRowBuilder.from(row)
        ),
    }).catch(() => {})
}

module.exports = { resetSelectMessage }