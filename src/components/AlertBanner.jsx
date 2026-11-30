export default function AlertBanner({ type = 'warning', title, message, onDismiss }) {
  const styles = {
    warning: {
      bg: 'border-amber-300/18 bg-amber-400/8',
      icon: 'text-amber-200',
      title: 'text-amber-100',
    },
    error: {
      bg: 'border-rose-300/18 bg-rose-400/8',
      icon: 'text-rose-200',
      title: 'text-rose-100',
    },
    success: {
      bg: 'border-emerald-300/18 bg-emerald-400/8',
      icon: 'text-emerald-100',
      title: 'text-emerald-100',
    },
    info: {
      bg: 'border-indigo-300/18 bg-indigo-400/8',
      icon: 'text-indigo-200',
      title: 'text-indigo-200',
    },
  }

  const style = styles[type]

  const icons = {
    warning: (
      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
      </svg>
    ),
    error: (
      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
      </svg>
    ),
    success: (
      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
      </svg>
    ),
    info: (
      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
      </svg>
    ),
  }

  return (
    <div className={`${style.bg} flex items-start gap-2.5 rounded-xl border px-3 py-2 backdrop-blur-xl`}>
      <div className={`mt-0.5 flex-shrink-0 [&_svg]:h-4 [&_svg]:w-4 ${style.icon}`}>{icons[type]}</div>
      <div className="flex-1 min-w-0">
        {title && <h4 className={`text-sm font-semibold ${style.title}`}>{title}</h4>}
        {/* slate-300, not slate-400: every banner sits on a tint, and slate-400
            measured 4.39:1 on the info tint. */}
        {message && <p className="mt-0.5 text-sm text-slate-300">{message}</p>}
      </div>
      {onDismiss && (
        <button
          onClick={onDismiss}
          aria-label="Dismiss"
          className="flex-shrink-0 text-slate-400 transition-colors hover:text-slate-100"
        >
          <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      )}
    </div>
  )
}
