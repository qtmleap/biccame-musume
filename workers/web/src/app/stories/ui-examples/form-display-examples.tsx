import { useEffect, useState } from 'react'
import { useForm } from 'react-hook-form'
import { toast } from 'sonner'
import * as Alert from '@/components/ui/alert'
import * as Avatar from '@/components/ui/avatar'
import * as Badge from '@/components/ui/badge'
import * as Button from '@/components/ui/button'
import * as Checkbox from '@/components/ui/checkbox'
import * as Form from '@/components/ui/form'
import * as Input from '@/components/ui/input'
import * as Label from '@/components/ui/label'
import * as Progress from '@/components/ui/progress'
import * as Select from '@/components/ui/select'
import * as Separator from '@/components/ui/separator'
import * as Skeleton from '@/components/ui/skeleton'
import * as Sonner from '@/components/ui/sonner'
import * as Textarea from '@/components/ui/textarea'
import * as Toggle from '@/components/ui/toggle'
import { cn } from '@/lib/utils'
import { character } from '@/stories/fixtures'

const FORM_DISPLAY_FAMILIES = [
  'alert',
  'avatar',
  'badge',
  'button',
  'checkbox',
  'form',
  'input',
  'label',
  'progress',
  'select',
  'separator',
  'skeleton',
  'sonner',
  'textarea',
  'toggle'
] as const

type FormDisplayFamily = (typeof FORM_DISPLAY_FAMILIES)[number]

export const isFormDisplayFamily = (family: string): family is FormDisplayFamily =>
  FORM_DISPLAY_FAMILIES.some((candidate) => candidate === family)

export const FormDisplayExample = ({
  family,
  disabled,
  onMessage
}: {
  family: FormDisplayFamily
  disabled: boolean
  onMessage: (message: string) => void
}) => {
  const [selected, setSelected] = useState('abeno')
  const [progress, setProgress] = useState(45)
  const form = useForm({
    defaultValues: {
      name: '',
      search: '',
      storeName: 'あべの店',
      description: '店舗の周年イベントを確認できます。'
    }
  })
  const action = () => onMessage('操作を確認しました')
  useEffect(() => {
    if (family === 'sonner') toast.success('Storybookの通知', { id: 'catalogue-toast' })
    return () => {
      toast.dismiss('catalogue-toast')
    }
  }, [family])
  switch (family) {
    case 'alert':
      return (
        <Alert.Alert>
          <Alert.AlertTitle>参照情報の確認</Alert.AlertTitle>
          <Alert.AlertDescription>イベント情報は公式の告知もご確認ください。</Alert.AlertDescription>
        </Alert.Alert>
      )
    case 'avatar':
      return (
        <Avatar.AvatarGroup>
          <Avatar.Avatar>
            <Avatar.AvatarImage src={character.character.image_url} alt='あべのたん' />
            <Avatar.AvatarFallback>あ</Avatar.AvatarFallback>
            <Avatar.AvatarBadge>✓</Avatar.AvatarBadge>
          </Avatar.Avatar>
          <Avatar.Avatar>
            <Avatar.AvatarFallback>京</Avatar.AvatarFallback>
          </Avatar.Avatar>
          <Avatar.AvatarGroupCount>+3</Avatar.AvatarGroupCount>
        </Avatar.AvatarGroup>
      )
    case 'badge':
      return (
        <div className='flex gap-3 flex-wrap'>
          <Badge.Badge>開催中</Badge.Badge>
          <Badge.Badge variant='secondary'>予告</Badge.Badge>
          <Badge.Badge variant='outline'>参考情報</Badge.Badge>
          <Badge.Badge variant='destructive'>終了</Badge.Badge>
        </div>
      )
    case 'button':
      return (
        <div className='flex gap-3 flex-wrap'>
          {(['default', 'secondary', 'outline', 'ghost', 'destructive', 'link'] as const).map((variant) => (
            <Button.Button
              key={variant}
              variant={variant}
              className={cn(variant === 'default' && 'bg-brand hover:bg-brand/90 text-brand-foreground')}
              disabled={disabled}
              onClick={action}
            >
              {variant}
            </Button.Button>
          ))}
        </div>
      )
    case 'checkbox':
      return (
        <div className='flex items-center gap-3'>
          <Checkbox.Checkbox id='checked' defaultChecked disabled={disabled} />
          <Label.Label htmlFor='checked'>開催中のイベントを表示</Label.Label>
        </div>
      )
    case 'form':
      return (
        <Form.Form {...form}>
          <form onSubmit={form.handleSubmit(action)}>
            <Form.FormField
              control={form.control}
              name='name'
              rules={{ required: '名前を入力してください' }}
              render={({ field }) => (
                <Form.FormItem>
                  <Form.FormLabel>名前</Form.FormLabel>
                  <Form.FormControl>
                    <Input.Input {...field} disabled={disabled} />
                  </Form.FormControl>
                  <Form.FormDescription>表示名を入力してください。</Form.FormDescription>
                  <Form.FormMessage />
                </Form.FormItem>
              )}
            />
            <Button.Button type='submit' className='mt-4 bg-brand hover:bg-brand/90 text-brand-foreground'>
              確認
            </Button.Button>
          </form>
        </Form.Form>
      )
    case 'input':
      return (
        <Form.Form {...form}>
          <Form.FormField
            control={form.control}
            name='search'
            render={({ field }) => (
              <Form.FormItem>
                <Form.FormLabel>キャラクター検索</Form.FormLabel>
                <Form.FormControl>
                  <Input.Input
                    {...field}
                    placeholder='名前を入力'
                    disabled={disabled}
                    onChange={(e) => {
                      field.onChange(e)
                      onMessage(e.target.value)
                    }}
                  />
                </Form.FormControl>
              </Form.FormItem>
            )}
          />
        </Form.Form>
      )
    case 'label':
      return (
        <Form.Form {...form}>
          <Form.FormField
            control={form.control}
            name='storeName'
            render={({ field }) => (
              <Form.FormItem>
                <Form.FormLabel>店舗名</Form.FormLabel>
                <Form.FormControl>
                  <Input.Input {...field} />
                </Form.FormControl>
              </Form.FormItem>
            )}
          />
        </Form.Form>
      )
    case 'progress':
      return (
        <div>
          <Progress.Progress value={progress} />
          <Button.Button
            className='mt-4 bg-brand hover:bg-brand/90 text-brand-foreground'
            onClick={() => setProgress((p) => Math.min(100, p + 10))}
          >
            進捗を増やす
          </Button.Button>
          <p>{progress}%</p>
        </div>
      )
    case 'select':
      return (
        <Select.Select value={selected} onValueChange={setSelected}>
          <Select.SelectTrigger className='w-72' disabled={disabled}>
            <Select.SelectValue placeholder='店舗を選択' />
          </Select.SelectTrigger>
          <Select.SelectContent>
            <Select.SelectGroup>
              <Select.SelectLabel>関西</Select.SelectLabel>
              <Select.SelectItem value='abeno'>あべの店</Select.SelectItem>
              <Select.SelectItem value='kyoto'>京都店</Select.SelectItem>
            </Select.SelectGroup>
            <Select.SelectSeparator />
            <Select.SelectGroup>
              <Select.SelectLabel>表示確認用の店舗</Select.SelectLabel>
              {Array.from({ length: 30 }, (_, i) => ({ id: `store-${i}`, label: `合成店舗 ${i + 1}` })).map((store) => (
                <Select.SelectItem key={store.id} value={store.id}>
                  {store.label}
                </Select.SelectItem>
              ))}
            </Select.SelectGroup>
          </Select.SelectContent>
        </Select.Select>
      )
    case 'separator':
      return (
        <div>
          <p>店舗情報</p>
          <Separator.Separator className='my-4' />
          <div className='flex h-8 items-center gap-4'>
            <p>キャラクター</p>
            <Separator.Separator orientation='vertical' />
            <p>イベント</p>
          </div>
        </div>
      )
    case 'skeleton':
      return (
        <div role='status' aria-label='読み込み中' className='flex items-center gap-4'>
          <Skeleton.Skeleton className='size-14 rounded-full' />
          <div className='space-y-3'>
            <Skeleton.Skeleton className='h-4 w-48' />
            <Skeleton.Skeleton className='h-4 w-32' />
          </div>
        </div>
      )
    case 'sonner':
      return (
        <>
          <Button.Button
            className='bg-brand hover:bg-brand/90 text-brand-foreground'
            onClick={() => toast.success('Storybookの通知', { id: 'catalogue-toast' })}
          >
            通知を表示
          </Button.Button>
          <Sonner.Toaster />
        </>
      )
    case 'textarea':
      return (
        <Form.Form {...form}>
          <Form.FormField
            control={form.control}
            name='description'
            render={({ field }) => (
              <Form.FormItem>
                <Form.FormLabel>イベント紹介</Form.FormLabel>
                <Form.FormControl>
                  <Textarea.Textarea
                    {...field}
                    disabled={disabled}
                    onChange={(e) => {
                      field.onChange(e)
                      onMessage(e.target.value)
                    }}
                  />
                </Form.FormControl>
              </Form.FormItem>
            )}
          />
        </Form.Form>
      )
    case 'toggle':
      return (
        <Toggle.Toggle aria-label='推しを表示' disabled={disabled} onPressedChange={action}>
          推し
        </Toggle.Toggle>
      )
  }
}
