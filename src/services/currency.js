const config = require('../config')

const RATES = { WL: 1, DL: 100, BGL: 10000 }

function parseCurrencyToWL(input) {
    const text = String(input == null ? '' : input)
    let total = 0

    const bgl = text.match(/(\d+)\s*BGL/i)
    const dl = text.match(/(\d+)\s*DL/i)
    const wl = text.match(/(\d+)\s*WL/i)

    if (bgl) total += parseInt(bgl[1]) * RATES.BGL
    if (dl) total += parseInt(dl[1]) * RATES.DL
    if (wl) total += parseInt(wl[1])

    if (!bgl && !dl && !wl) {
        const num = parseInt(text)
        if (!isNaN(num)) total = num
    }

    return total
}

function formatCurrency(wl) {
    const bgl = Math.floor(wl / RATES.BGL)
    const dl = Math.floor((wl % RATES.BGL) / RATES.DL)
    const wlRem = wl % RATES.DL

    const parts = []
    if (bgl > 0) parts.push(`${bgl} ${config.emoji.bgl}`)
    if (dl > 0) parts.push(`${dl} ${config.emoji.dl}`)
    if (wlRem > 0 || parts.length === 0) parts.push(`${wlRem} ${config.emoji.wl}`)

    return parts.join(' ')
}

function formatIDR(n) {
    return new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', minimumFractionDigits: 0 }).format(n)
}

function idrToWL(idr, buyRateDL) {
    if (
        !Number.isSafeInteger(idr) ||
        idr <= 0 ||
        !Number.isSafeInteger(buyRateDL) ||
        buyRateDL <= 0
    ) {
        return null
    }

    const numerator = BigInt(idr) * 100n
    const denominator = BigInt(buyRateDL)

    const wl = (numerator + denominator - 1n) / denominator

    if (wl > BigInt(Number.MAX_SAFE_INTEGER)) {
        return null
    }

    return Number(wl)
}

function formatPriceWithWL(priceIDR, priceWL) {
    if (!Number.isSafeInteger(priceIDR) || priceIDR <= 0) return 'Price unavailable'
    if (!Number.isSafeInteger(priceWL) || priceWL <= 0) return `${formatIDR(priceIDR)} / Rate unavailable`
    return `${formatIDR(priceIDR)} / ${formatCurrency(priceWL)}`
}

function formatProductPrice(priceIDR, buyRateDL) {
    if (!Number.isSafeInteger(priceIDR) || priceIDR <= 0) return 'Price unavailable'
    return formatPriceWithWL(priceIDR, idrToWL(priceIDR, buyRateDL))
}

function formatScriptPriceText(priceIDR, buyRateDL) {
    if (!Number.isSafeInteger(priceIDR) || priceIDR <= 0) {
        return 'Price unavailable'
    }

    const priceWL = idrToWL(priceIDR, buyRateDL)

    if (!Number.isSafeInteger(priceWL) || priceWL <= 0) {
        return `${formatIDR(priceIDR)} / Rate unavailable`
    }

    const bgl = Math.floor(priceWL / 10000)
    const dl = Math.floor((priceWL % 10000) / 100)
    const wl = priceWL % 100

    const parts = []

    if (bgl > 0) parts.push(`${bgl} BGL`)
    if (dl > 0) parts.push(`${dl} DL`)
    if (wl > 0 || parts.length === 0) parts.push(`${wl} WL`)

    return `${formatIDR(priceIDR)} / ${parts.join(' ')}`
}

function buyerPriceText(product, buyRateDL) {
    return formatProductPrice(product?.priceIDR, buyRateDL)
}

module.exports = {
    RATES,
    parseCurrencyToWL,
    formatCurrency,
    formatIDR,
    buyerPriceText,
    formatPriceWithWL,
    formatProductPrice,
    formatScriptPriceText,
    idrToWL,
}
