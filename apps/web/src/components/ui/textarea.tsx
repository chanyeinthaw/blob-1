import * as React from 'react'
import { cn } from '~/lib/utils'

function Textarea({ className, ...props }: React.ComponentProps<'textarea'>) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        'flex field-sizing-content min-h-16 w-full rounded-[10px] border border-input bg-card px-3 py-2.5 text-base leading-[1.45] text-foreground transition-colors outline-none placeholder:text-[#87888a] hover:border-[#c4c4c8] focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/20 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive md:rounded-[8px] md:py-2 md:text-[13px] md:leading-normal',
        className,
      )}
      {...props}
    />
  )
}

export { Textarea }
