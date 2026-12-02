import { type FormEvent, type ReactNode } from 'react'
import { X } from 'lucide-react'
import { toast } from 'sonner'

interface ModalProps {
  open: boolean
  title: string
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
  width?: string
}

export function Modal({ open, title, onClose, children, footer, width }: ModalProps) {
  if (!open) return null
  return (
    <dialog className="modal modal-open" open>
      <div
        className={`modal-box ${width ?? 'max-w-lg'} w-full border border-base-300 bg-base-100 p-0 shadow-2xl`}
      >
        <div className="flex items-center justify-between border-b border-base-300 px-5 py-4">
          <h3 className="text-base font-semibold">{title}</h3>
          <button
            type="button"
            onClick={onClose}
            className="btn btn-ghost btn-sm btn-circle"
            aria-label="关闭"
          >
            <X size={16} />
          </button>
        </div>
        <div className="max-h-[72vh] overflow-y-auto px-5 py-4">{children}</div>
        {footer ? (
          <div className="modal-action mt-0 border-t border-base-300 px-5 py-3.5">{footer}</div>
        ) : null}
      </div>
      <div className="modal-backdrop bg-black/55 backdrop-blur-[1px]" onClick={onClose} />
    </dialog>
  )
}

interface ConfirmModalProps {
  open: boolean
  title: string
  message: ReactNode
  confirmText?: string
  danger?: boolean
  loading?: boolean
  onCancel: () => void
  onConfirm: () => void
}

export function ConfirmModal({
  open,
  title,
  message,
  confirmText = '确认',
  danger = false,
  loading = false,
  onCancel,
  onConfirm,
}: ConfirmModalProps) {
  return (
    <Modal
      open={open}
      title={title}
      onClose={loading ? () => {} : onCancel}
      width="max-w-md"
      footer={
        <>
          <button
            type="button"
            onClick={onCancel}
            disabled={loading}
            className="btn btn-ghost btn-sm"
          >
            取消
          </button>
          <button
            type="button"
            onClick={(e: FormEvent) => {
              e.preventDefault()
              onConfirm()
            }}
            disabled={loading}
            className={`btn btn-sm ${danger ? 'btn-error' : 'btn-primary'}`}
          >
            {loading ? <span className="loading loading-spinner loading-xs" /> : null}
            {loading ? '处理中…' : confirmText}
          </button>
        </>
      }
    >
      <div className="text-sm leading-relaxed text-base-content/80">{message}</div>
    </Modal>
  )
}

export function extractFieldError(errors: ReadonlyArray<unknown>): string | null {
  for (const err of errors) {
    if (!err) continue
    if (typeof err === 'string') return err
    if (
      typeof err === 'object' &&
      'message' in err &&
      typeof (err as { message: unknown }).message === 'string'
    ) {
      return (err as { message: string }).message
    }
  }
  return null
}

export interface FieldProps {
  label: string
  required?: boolean
  hint?: string
  error?: string | null
  children: ReactNode
}

export function Field({ label, required, hint, error, children }: FieldProps) {
  return (
    <fieldset className="fieldset w-full p-0">
      <legend className="fieldset-legend pb-1 text-sm font-medium text-base-content/85">
        {label}
        {required ? <span className="ml-0.5 text-error">*</span> : null}
      </legend>
      {children}
      {error ? (
        <p className="label pt-1 text-xs text-error">{error}</p>
      ) : hint ? (
        <p className="label pt-1 text-xs text-base-content/55">{hint}</p>
      ) : null}
    </fieldset>
  )
}

export const inputClass = 'input input-sm w-full'
export const textareaClass = 'textarea w-full text-sm'
export const selectClass = 'select select-sm w-full'
export const toggleClass = 'toggle toggle-primary toggle-sm'

export function fieldInputClass(hasError?: boolean): string {
  return hasError ? 'input input-sm input-error w-full' : inputClass
}

export function fieldTextareaClass(hasError?: boolean): string {
  return hasError ? 'textarea textarea-error w-full text-sm' : textareaClass
}

export function fieldSelectClass(hasError?: boolean): string {
  return hasError ? 'select select-sm select-error w-full' : selectClass
}

export { toast }

export type ToastKind = 'success' | 'error' | 'warning' | 'info'

export function useToast() {
  const show = (message: string, kind: ToastKind = 'success') => {
    switch (kind) {
      case 'error':
        toast.error(message)
        break
      case 'warning':
        toast.warning(message)
        break
      case 'info':
        toast.info(message)
        break
      default:
        toast.success(message)
        break
    }
  }

  return { show, element: null }
}
