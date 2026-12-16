import { cva, type VariantProps } from "class-variance-authority"
import type { ButtonHTMLAttributes } from "react"
import { cn } from "@/lib/utils.ts"

const buttonVariants = cva("btn", {
  variants: {
    variant: {
      pri: "pri",
      out: "out",
      ghost: "ghost",
      sec: "sec",
      dest: "dest",
    },
    size: {
      sm: "sm",
      md: "",
      lg: "lg",
    },
  },
  defaultVariants: {
    variant: "pri",
    size: "md",
  },
})

export function Button({
  className,
  variant,
  size,
  type = "button",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & VariantProps<typeof buttonVariants>) {
  return <button type={type} className={cn(buttonVariants({ variant, size }), className)} {...props} />
}
