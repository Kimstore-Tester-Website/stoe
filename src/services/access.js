const config = require('../config')

function isOwner(member) {
    if (!member || !member.roles || !member.roles.cache) return false
    return member.roles.cache.has(config.ownerRoleId)
        || member.permissions.has('Administrator')
}

module.exports = { isOwner }
