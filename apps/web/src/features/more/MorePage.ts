import type { Html } from 'effect/ui/html'

import { ColorIcon, type IconName, LineIcon } from '~/components/Icon'
import { focusRingClassName } from '~/components/layout/Page'
import { PhoneHeader, phoneButtonClass } from '~/components/layout/Phone'
import { cn } from '~/lib/utils'
import { AppRoute } from '~/routes'

const tiles: ReadonlyArray<{
  readonly icon: IconName
  readonly label: string
  readonly href: string
}> = [
  { icon: 'tasks', label: 'Tasks', href: AppRoute.Tasks.href() },
  { icon: 'schedules', label: 'Schedules', href: AppRoute.Schedules.href() },
  { icon: 'files', label: 'Files', href: AppRoute.Files.href() },
  { icon: 'devices', label: 'Devices', href: AppRoute.Machines.href() },
  { icon: 'skills', label: 'Skills', href: AppRoute.SettingsSkills.href() },
  { icon: 'browser', label: 'Browser', href: AppRoute.SettingsBrowser.href() },
]

/** A phone's third tab: the pages that the other two do not have, as tiles. */
export function MorePage<M>(h: Html.H<M>, runningTasks: number) {
  return h.div.class('flex min-h-0 flex-1 flex-col').children(
    PhoneHeader(h, {
      middle: h.h1.children('More'),
      right: h.a
        .attrs({ href: AppRoute.Settings.href(), 'aria-label': 'Settings', 'data-tile': '' })
        .class(phoneButtonClass)
        .children(LineIcon(h, 'settings', 'size-[25px]')),
    }),
    h.div
      .class('grid min-h-0 flex-1 auto-rows-[118px] grid-cols-2 gap-3.5 overflow-y-auto p-4')
      .children(
        tiles.map(({ icon, label, href }) =>
          h.a
            .key(icon)
            .attrs({ href, 'data-tile': '' })
            .class(
              cn(
                'flex flex-col justify-between rounded-[28px] border border-black/[0.07] bg-card p-[18px] text-[17px] font-medium shadow-[0_5px_16px_rgba(0,0,0,0.05)]',
                focusRingClassName,
              ),
            )
            .children(
              h.span
                .class('flex items-baseline justify-between')
                .children(
                  label,
                  icon === 'tasks' && runningTasks > 0
                    ? h.span
                        .class('text-[14px] font-semibold text-muted-foreground tabular-nums')
                        .children(String(runningTasks))
                    : null,
                ),
              ColorIcon(h, icon, 'size-[34px]'),
            ),
        ),
      ),
  )
}
