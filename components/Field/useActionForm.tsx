'use client';

import { useState, useTransition, type FormEvent } from 'react';
import { FieldError } from '@/components/Field/Field';
import { useToast } from '@/components/Toast/Toast';
import type { ActionResult } from '@/lib/validation/money';

/** Submit a form to a server action; show/focus field errors in place, or toast `done`. */
export function useActionForm(
  action: (data: FormData) => Promise<ActionResult>,
  done: string,
  { reset = true, onSuccess }: { reset?: boolean; onSuccess?: () => void } = {},
) {
  const toast = useToast();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState('');
  const [pending, startTransition] = useTransition();

  function submit(event: FormEvent<HTMLFormElement>, overrideDone?: string) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    startTransition(async () => {
      const result = await action(data);
      if (!result.ok) {
        setErrors(result.fieldErrors);
        setFormError(Object.keys(result.fieldErrors).length ? '' : result.message);
        const first = Object.keys(result.fieldErrors)[0];
        const field = first && form.elements.namedItem(first);
        if (field instanceof HTMLElement) field.focus();
        return;
      }
      setErrors({});
      setFormError('');
      if (reset) form.reset();
      onSuccess?.();
      toast(overrideDone ?? done);
    });
  }

  const describe = (field: string) =>
    errors[field] ? { 'aria-describedby': `e-${field}`, invalid: true } : {};
  const error = (field: string) =>
    errors[field] && <FieldError id={`e-${field}`}>{errors[field]}</FieldError>;
  const summary = formError && <FieldError>{formError}</FieldError>;
  const clearErrors = () => {
    setErrors({});
    setFormError('');
  };
  return { submit, pending, errors, formError, describe, error, summary, clearErrors };
}
