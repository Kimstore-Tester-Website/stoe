
function makeRateLimiter({ max, windowMs, onLimit }) {
    const hits = new Map()

    setInterval(() => {
        const cutoff = Date.now() - windowMs
        for (const [ip, arr] of hits) {
            while (arr.length && arr[0] <= cutoff) arr.shift()
            if (arr.length === 0) hits.delete(ip)
        }
    }, windowMs).unref()

    return function limited(req, res, next) {
        const ip = req.ip || (req.socket && req.socket.remoteAddress) || 'unknown'
        const now = Date.now()
        const cutoff = now - windowMs

        let arr = hits.get(ip)
        if (!arr) { arr = []; hits.set(ip, arr) }
        while (arr.length && arr[0] <= cutoff) arr.shift()

        if (arr.length >= max) {
            if (typeof onLimit === 'function') return onLimit(req, res)
            return res.status(429).json({ error: 'Slow down' })
        }
        arr.push(now)
        return next()
    }
}

module.exports = { makeRateLimiter }
