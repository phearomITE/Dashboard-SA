import { h } from 'vue'

export function filterMatches(selection, value) {
  return !selection || String(selection).split('|').includes(String(value))
}

export default {
  name: 'MapMultiSelect',
  props: {
    modelValue: { type: String, default: '' },
    options: { type: Array, default: () => [] },
    label: { type: String, required: true },
  },
  emits: ['update:modelValue'],
  data() {
    return { open: false, search: '' }
  },
  computed: {
    selected() { return this.modelValue ? this.modelValue.split('|') : [] },
    visibleOptions() {
      const term = this.search.trim().toLocaleLowerCase()
      return this.options.filter(value => String(value).toLocaleLowerCase().includes(term))
    },
    summary() {
      if (!this.selected.length) return 'All ' + this.label.toLowerCase() + 's'
      return this.selected.length === 1 ? this.selected[0] : this.selected.length + ' selected'
    },
  },
  mounted() { document.addEventListener('pointerdown', this.outside) },
  beforeUnmount() { document.removeEventListener('pointerdown', this.outside) },
  methods: {
    outside(event) { if (!this.$el.contains(event.target)) this.open = false },
    close() { this.open = false; this.$refs.trigger?.focus() },
    toggle(value) {
      const next = this.selected.includes(value)
        ? this.selected.filter(item => item !== value)
        : [...this.selected, value]
      this.$emit('update:modelValue', next.join('|'))
    },
  },
  render() {
    const id = 'map-multi-' + this.$.uid
    return h('div', {
      class: 'map-multi',
      onKeydown: event => { if (event.key === 'Escape') { event.stopPropagation(); this.close() } },
    }, [
      h('button', {
        ref: 'trigger', type: 'button', class: ['map-multi-trigger', { selected: this.selected.length }],
        'aria-label': this.label, 'aria-expanded': this.open, 'aria-controls': id,
        onClick: () => {
          this.open = !this.open
          this.search = ''
          if (this.open) this.$nextTick(() => this.$refs.search?.focus())
        },
      }, [h('span', this.summary), h('span', { 'aria-hidden': 'true' }, this.open ? '⌃' : '⌄')]),
      this.open ? h('div', { id, class: 'map-multi-menu', role: 'group', 'aria-label': this.label + ' selection' }, [
        h('input', {
          ref: 'search', type: 'search', class: 'map-multi-search',
          placeholder: 'Search ' + this.label.toLowerCase() + 's…',
          'aria-label': 'Search ' + this.label.toLowerCase() + 's',
          value: this.search, onInput: event => { this.search = event.target.value },
        }),
        h('div', { class: 'map-multi-options' }, this.visibleOptions.length
          ? this.visibleOptions.map(value => h('label', {
            key: value, class: ['map-multi-option', { checked: this.selected.includes(value) }],
          }, [
            h('input', { type: 'checkbox', checked: this.selected.includes(value), onChange: () => this.toggle(value) }),
            h('span', value),
          ]))
          : h('p', { class: 'map-multi-empty' }, 'No matches')),
        h('div', { class: 'map-multi-footer' }, [
          h('span', this.selected.length + ' selected'),
          h('button', { type: 'button', onClick: () => this.$emit('update:modelValue', '') }, 'Clear'),
          h('button', { type: 'button', class: 'map-multi-done', onClick: this.close }, 'Done'),
        ]),
      ]) : null,
    ])
  },
}
