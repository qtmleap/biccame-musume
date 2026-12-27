import { useState } from 'react'
import { FormDisplayExample, isFormDisplayFamily } from '@/stories/ui-examples/form-display-examples'
import { isOverlayNavigationFamily, OverlayNavigationExample } from '@/stories/ui-examples/overlay-navigation-examples'

export const UIExample = ({ family, disabled = false }: { family: string; disabled?: boolean }) => {
  const [message, setMessage] = useState('')
  const content = (() => {
    if (isOverlayNavigationFamily(family)) return <OverlayNavigationExample family={family} onMessage={setMessage} />
    if (isFormDisplayFamily(family))
      return <FormDisplayExample family={family} disabled={disabled} onMessage={setMessage} />
    throw new Error(`Missing UI family composition: ${family}`)
  })()
  return (
    <section className='mx-auto max-w-3xl p-4' data-testid='ui-family' data-ui-family={family}>
      {content}
      {message && (
        <p role='status' className='mt-4'>
          {message}
        </p>
      )}
    </section>
  )
}
