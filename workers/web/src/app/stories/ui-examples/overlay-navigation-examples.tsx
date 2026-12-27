import { useState } from 'react'
import * as Accordion from '@/components/ui/accordion'
import * as AlertDialog from '@/components/ui/alert-dialog'
import * as Breadcrumb from '@/components/ui/breadcrumb'
import * as Button from '@/components/ui/button'
import * as Carousel from '@/components/ui/carousel'
import * as Checkbox from '@/components/ui/checkbox'
import * as Command from '@/components/ui/command'
import * as Dialog from '@/components/ui/dialog'
import * as Drawer from '@/components/ui/drawer'
import * as Label from '@/components/ui/label'
import * as Pagination from '@/components/ui/pagination'
import * as Popover from '@/components/ui/popover'
import * as Sheet from '@/components/ui/sheet'
import * as Tabs from '@/components/ui/tabs'
import * as Tooltip from '@/components/ui/tooltip'

const OVERLAY_NAVIGATION_FAMILIES = [
  'accordion',
  'alert-dialog',
  'breadcrumb',
  'carousel',
  'command',
  'dialog',
  'drawer',
  'pagination',
  'popover',
  'sheet',
  'tabs',
  'tooltip'
] as const

type OverlayNavigationFamily = (typeof OVERLAY_NAVIGATION_FAMILIES)[number]

export const isOverlayNavigationFamily = (family: string): family is OverlayNavigationFamily =>
  OVERLAY_NAVIGATION_FAMILIES.some((candidate) => candidate === family)

export const OverlayNavigationExample = ({
  family,
  onMessage
}: {
  family: OverlayNavigationFamily
  onMessage: (message: string) => void
}) => {
  const [open, setOpen] = useState(true)
  const [page, setPage] = useState(1)
  const action = () => onMessage('操作を確認しました')
  switch (family) {
    case 'accordion':
      return (
        <Accordion.Accordion type='single' collapsible defaultValue='store'>
          <Accordion.AccordionItem value='store'>
            <Accordion.AccordionTrigger>店舗情報</Accordion.AccordionTrigger>
            <Accordion.AccordionContent>
              あべのキューズモール店の営業時間は10:00〜21:00です。
            </Accordion.AccordionContent>
          </Accordion.AccordionItem>
          <Accordion.AccordionItem value='access'>
            <Accordion.AccordionTrigger>アクセス</Accordion.AccordionTrigger>
            <Accordion.AccordionContent>天王寺駅から徒歩3分</Accordion.AccordionContent>
          </Accordion.AccordionItem>
        </Accordion.Accordion>
      )
    case 'alert-dialog':
      return (
        <AlertDialog.AlertDialog open={open} onOpenChange={setOpen}>
          <AlertDialog.AlertDialogTrigger asChild>
            <Button.Button className='bg-brand hover:bg-brand/90 text-brand-foreground'>削除を確認</Button.Button>
          </AlertDialog.AlertDialogTrigger>
          <AlertDialog.AlertDialogContent>
            <AlertDialog.AlertDialogHeader>
              <AlertDialog.AlertDialogTitle>表示データを削除しますか？</AlertDialog.AlertDialogTitle>
              <AlertDialog.AlertDialogDescription>
                Storybook内の表示用確認です。実データは削除しません。
              </AlertDialog.AlertDialogDescription>
              <AlertDialog.AlertDialogMedia>
                <span aria-hidden>!</span>
              </AlertDialog.AlertDialogMedia>
            </AlertDialog.AlertDialogHeader>
            <AlertDialog.AlertDialogFooter>
              <AlertDialog.AlertDialogCancel>キャンセル</AlertDialog.AlertDialogCancel>
              <AlertDialog.AlertDialogAction
                className='bg-brand! hover:bg-brand/90! text-brand-foreground!'
                onClick={action}
              >
                確認
              </AlertDialog.AlertDialogAction>
            </AlertDialog.AlertDialogFooter>
          </AlertDialog.AlertDialogContent>
        </AlertDialog.AlertDialog>
      )
    case 'breadcrumb':
      return (
        <Breadcrumb.Breadcrumb>
          <Breadcrumb.BreadcrumbList>
            <Breadcrumb.BreadcrumbItem>
              <Breadcrumb.BreadcrumbLink href='#home'>ホーム</Breadcrumb.BreadcrumbLink>
            </Breadcrumb.BreadcrumbItem>
            <Breadcrumb.BreadcrumbSeparator />
            <Breadcrumb.BreadcrumbItem>
              <Breadcrumb.BreadcrumbEllipsis />
            </Breadcrumb.BreadcrumbItem>
            <Breadcrumb.BreadcrumbSeparator />
            <Breadcrumb.BreadcrumbItem>
              <Breadcrumb.BreadcrumbPage>キャラクター詳細</Breadcrumb.BreadcrumbPage>
            </Breadcrumb.BreadcrumbItem>
          </Breadcrumb.BreadcrumbList>
        </Breadcrumb.Breadcrumb>
      )
    case 'carousel':
      return (
        <Carousel.Carousel className='mx-auto max-w-xs'>
          <Carousel.CarouselContent>
            {['あべのたん', 'きょうとたん', 'たかつきたん'].map((name) => (
              <Carousel.CarouselItem key={name}>
                <div className='bg-card border rounded-xl p-12 text-center'>{name}</div>
              </Carousel.CarouselItem>
            ))}
          </Carousel.CarouselContent>
          <Carousel.CarouselPrevious />
          <Carousel.CarouselNext />
        </Carousel.Carousel>
      )
    case 'command':
      return (
        <Command.CommandDialog open={open} onOpenChange={setOpen}>
          <Command.CommandInput placeholder='店舗を検索' />
          <Command.CommandList>
            <Command.CommandEmpty>一致する店舗がありません</Command.CommandEmpty>
            <Command.CommandGroup heading='関西'>
              <Command.CommandItem onSelect={action}>
                あべの店<Command.CommandShortcut>⌘A</Command.CommandShortcut>
              </Command.CommandItem>
              <Command.CommandItem onSelect={action}>京都店</Command.CommandItem>
            </Command.CommandGroup>
            <Command.CommandSeparator />
            <Command.CommandGroup heading='その他'>
              <Command.CommandItem onSelect={action}>全国の店舗</Command.CommandItem>
            </Command.CommandGroup>
          </Command.CommandList>
        </Command.CommandDialog>
      )
    case 'dialog':
      return (
        <Dialog.Dialog open={open} onOpenChange={setOpen}>
          <Dialog.DialogTrigger asChild>
            <Button.Button className='bg-brand hover:bg-brand/90 text-brand-foreground'>詳細を開く</Button.Button>
          </Dialog.DialogTrigger>
          <Dialog.DialogContent>
            <Dialog.DialogHeader>
              <Dialog.DialogTitle>キャラクター詳細</Dialog.DialogTitle>
              <Dialog.DialogDescription>店舗とキャラクターの表示用ダイアログ</Dialog.DialogDescription>
            </Dialog.DialogHeader>
            <p>あべのたん / あべのキューズモール店</p>
            <Dialog.DialogFooter>
              <Dialog.DialogClose asChild>
                <Button.Button variant='outline'>閉じる</Button.Button>
              </Dialog.DialogClose>
            </Dialog.DialogFooter>
          </Dialog.DialogContent>
        </Dialog.Dialog>
      )
    case 'drawer':
      return (
        <Drawer.Drawer open={open} onOpenChange={setOpen}>
          <Drawer.DrawerTrigger asChild>
            <Button.Button className='bg-brand hover:bg-brand/90 text-brand-foreground'>記念日を開く</Button.Button>
          </Drawer.DrawerTrigger>
          <Drawer.DrawerContent>
            <Drawer.DrawerHeader>
              <Drawer.DrawerTitle>10月2日の記念日</Drawer.DrawerTitle>
              <Drawer.DrawerDescription>店舗の記念日を確認できます。</Drawer.DrawerDescription>
            </Drawer.DrawerHeader>
            <p className='p-4'>きょうとたんのお誕生日</p>
            <Drawer.DrawerFooter>
              <Drawer.DrawerClose asChild>
                <Button.Button variant='outline'>閉じる</Button.Button>
              </Drawer.DrawerClose>
            </Drawer.DrawerFooter>
          </Drawer.DrawerContent>
        </Drawer.Drawer>
      )
    case 'pagination':
      return (
        <Pagination.Pagination>
          <Pagination.PaginationContent>
            <Pagination.PaginationItem>
              <Pagination.PaginationPrevious
                href='#previous'
                onClick={(e) => {
                  e.preventDefault()
                  setPage((p) => Math.max(1, p - 1))
                }}
              />
            </Pagination.PaginationItem>
            {[1, 2, 3].map((n) => (
              <Pagination.PaginationItem key={n}>
                <Pagination.PaginationLink
                  href={`#page-${n}`}
                  isActive={page === n}
                  onClick={(e) => {
                    e.preventDefault()
                    setPage(n)
                  }}
                >
                  {n}
                </Pagination.PaginationLink>
              </Pagination.PaginationItem>
            ))}
            <Pagination.PaginationItem>
              <Pagination.PaginationEllipsis />
            </Pagination.PaginationItem>
            <Pagination.PaginationItem>
              <Pagination.PaginationNext
                href='#next'
                onClick={(e) => {
                  e.preventDefault()
                  setPage((p) => Math.min(3, p + 1))
                }}
              />
            </Pagination.PaginationItem>
          </Pagination.PaginationContent>
        </Pagination.Pagination>
      )
    case 'popover':
      return (
        <Popover.Popover open={open} onOpenChange={setOpen}>
          <Popover.PopoverAnchor>
            <span>検索条件</span>
          </Popover.PopoverAnchor>
          <Popover.PopoverTrigger asChild>
            <Button.Button className='bg-brand hover:bg-brand/90 text-brand-foreground'>条件を開く</Button.Button>
          </Popover.PopoverTrigger>
          <Popover.PopoverContent>
            <Popover.PopoverHeader>
              <Popover.PopoverTitle>地域で絞り込み</Popover.PopoverTitle>
              <Popover.PopoverDescription>条件はこのプレビュー内で反映されます。</Popover.PopoverDescription>
            </Popover.PopoverHeader>
            <Checkbox.Checkbox id='region' defaultChecked />
            <Label.Label htmlFor='region'>関西</Label.Label>
          </Popover.PopoverContent>
        </Popover.Popover>
      )
    case 'sheet':
      return (
        <Sheet.Sheet open={open} onOpenChange={setOpen}>
          <Sheet.SheetTrigger asChild>
            <Button.Button className='bg-brand hover:bg-brand/90 text-brand-foreground'>条件を開く</Button.Button>
          </Sheet.SheetTrigger>
          <Sheet.SheetContent>
            <Sheet.SheetHeader>
              <Sheet.SheetTitle>イベントの検索条件</Sheet.SheetTitle>
              <Sheet.SheetDescription>地域と店舗を組み合わせて選択できます。</Sheet.SheetDescription>
            </Sheet.SheetHeader>
            <div className='p-4'>
              <Checkbox.Checkbox id='sheet-region' defaultChecked />
              <Label.Label htmlFor='sheet-region'>関西</Label.Label>
            </div>
            <Sheet.SheetFooter>
              <Sheet.SheetClose asChild>
                <Button.Button className='bg-brand hover:bg-brand/90 text-brand-foreground'>条件を反映</Button.Button>
              </Sheet.SheetClose>
            </Sheet.SheetFooter>
          </Sheet.SheetContent>
        </Sheet.Sheet>
      )
    case 'tabs':
      return (
        <Tabs.Tabs defaultValue='characters'>
          <Tabs.TabsList>
            <Tabs.TabsTrigger value='characters'>キャラクター</Tabs.TabsTrigger>
            <Tabs.TabsTrigger value='events'>イベント</Tabs.TabsTrigger>
          </Tabs.TabsList>
          <Tabs.TabsContent value='characters'>あべのたん・きょうとたん</Tabs.TabsContent>
          <Tabs.TabsContent value='events'>秋のお誕生日イベント</Tabs.TabsContent>
        </Tabs.Tabs>
      )
    case 'tooltip':
      return (
        <Tooltip.TooltipProvider>
          <Tooltip.Tooltip defaultOpen>
            <Tooltip.TooltipTrigger asChild>
              <Button.Button className='bg-brand hover:bg-brand/90 text-brand-foreground'>応援</Button.Button>
            </Tooltip.TooltipTrigger>
            <Tooltip.TooltipContent>今日の応援を送る</Tooltip.TooltipContent>
          </Tooltip.Tooltip>
        </Tooltip.TooltipProvider>
      )
  }
}
