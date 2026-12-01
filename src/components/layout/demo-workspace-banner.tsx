import Link from 'next/link';
import { Button } from '@/components/ui/button';

export function ExitToMainPage({ endDemo = false }: { endDemo?: boolean }) {
  const className = 'min-h-11 px-3 font-semibold text-primary';

  if (endDemo) {
    return (
      <form action="/api/demo/session" method="post">
        <input type="hidden" name="intent" value="exit" />
        <Button type="submit" variant="outline" className={className}>Exit to Main Page</Button>
      </form>
    );
  }

  return <Button asChild variant="outline" className={className}><Link href="/">Exit to Main Page</Link></Button>;
}

export function DemoWorkspaceBanner({ showWorkflows = false, academyPractice = false }: { showWorkflows?: boolean; academyPractice?: boolean }) {
  return (
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b bg-primary/5 px-4 py-1 text-xs sm:px-6">
      <p className="py-1 font-semibold text-heading">Demo workspace <span className="font-normal text-muted-foreground">· Sample data</span></p>
      <div className="ml-auto flex flex-wrap items-center justify-end gap-x-4 gap-y-1">
        {academyPractice && <Link className="inline-flex min-h-11 items-center font-semibold text-primary underline" href="/academy-training">Back to Training</Link>}
        {showWorkflows && !academyPractice && <Link className="inline-flex min-h-11 items-center font-semibold text-primary underline" href="/harborline-demo">Sample workflows</Link>}
        <ExitToMainPage endDemo />
      </div>
    </div>
  );
}
