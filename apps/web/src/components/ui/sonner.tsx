import { Toaster as Sonner, type ToasterProps } from 'sonner'

function Toaster(props: ToasterProps) {
  return (
    <Sonner
      theme="light"
      position="bottom-center"
      offset={{ bottom: 'max(16px, env(safe-area-inset-bottom))' }}
      mobileOffset={{ bottom: 'max(16px, env(safe-area-inset-bottom))' }}
      toastOptions={{
        classNames: {
          toast:
            '!rounded-[10px] !border-border !bg-popover !px-3.5 !py-2 !text-[13px] !font-medium !text-popover-foreground !shadow-[var(--shadow-popover)]',
        },
      }}
      {...props}
    />
  )
}

export { Toaster }
