export const defaultPaper = 'letter'

const paperSizes = new Map([
  ['letter', { width: '8.5in', height: '11in', pageSize: 'letter' }],
  ['a4', { width: '210mm', height: '297mm', pageSize: 'A4' }],
])

export const paperNames = [...paperSizes.keys()].join(', ')

export function getPaperSize(value, option) {
  const size = typeof value === 'string' && paperSizes.get(value.toLowerCase())
  if (!size) throw new Error(`${option} must be one of ${paperNames}.`)
  return size
}
