const { handleModal, handleSelect, handleOwnerInteraction } = require('../handlers')
const { routeBuyButton } = require('../handlers/buttons')
const { handleLicenseInteraction } = require('../handlers/license')

module.exports = {
    name: 'interactionCreate',

    async execute(interaction) {
        if ((interaction.customId || '').startsWith('licenseIdentity_buyer_')) {
            return handleLicenseInteraction(interaction)
        }

        if ((interaction.customId || '').startsWith('ctrl_')) {
            return handleOwnerInteraction(interaction)
        }

        if (interaction.isButton()) {
            return routeBuyButton(interaction)
        }

        if (interaction.isStringSelectMenu()) {
            return handleSelect(interaction)
        }

        if (interaction.isModalSubmit()) {
            return handleModal(interaction)
        }
    }
}