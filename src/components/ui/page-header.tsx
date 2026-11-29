import type { SuiteProductId } from '@/lib/product-suite';
import { cn } from '@/lib/utils';
import { InvexiqsProductLogo } from './invexiqs-product-logo';
import styles from './page-header.module.css';

interface PageHeaderProps {
  title: string;
  product?: SuiteProductId;
  description?: string;
  actions?: React.ReactNode;
}

export function PageHeader({ title, description, actions, product }: PageHeaderProps) {
  return (
    <div className={styles.container}>
      <div className={cn(styles.layout, actions && styles.withActions)}>
        <div className="min-w-0">
          {product && <InvexiqsProductLogo product={product} className="mb-2 text-sm dark:text-foreground" />}
          <h1 className="break-words text-xl font-semibold tracking-tight text-heading">{title}</h1>
          {description && <p className="mt-1 break-words text-sm leading-relaxed text-muted-foreground">{description}</p>}
        </div>
        {actions && <div className={cn(styles.actions, 'flex min-w-0 flex-wrap items-center gap-2')}>{actions}</div>}
      </div>
    </div>
  );
}
