export function matchesAreaScope(properties = {}, filters = {}) {
  return ['region', 'dealer'].every(key => {
    const selected = String(filters[key] || '').split('|').filter(Boolean)
    return !selected.length || selected.some(value =>
      value.trim().toUpperCase() === String(properties[key] || '').trim().toUpperCase())
  })
}
