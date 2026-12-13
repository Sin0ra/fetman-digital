import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

describe('homepage portfolio structure', () => {
  it('contains separate Graphic Design and IT portfolio sections', () => {
    const html = readFileSync(resolve(process.cwd(), '..', 'index.html'), 'utf8')
    const page = new DOMParser().parseFromString(html, 'text/html')

    expect(page.querySelector('#portfolio')).not.toBeNull()
    expect(page.querySelector('[data-portfolio-department="Graphic Design"]')).not.toBeNull()
    expect(page.querySelector('[data-portfolio-department="IT"]')).not.toBeNull()
  })
})
