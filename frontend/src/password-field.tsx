import { useId, useState, type ComponentProps } from "react";

export function PasswordField({
  label,
  ...props
}: ComponentProps<"input"> & { label: string }) {
  const id = useId();
  const [shown, setShown] = useState(false);
  const action = shown ? "Скрыть пароль" : "Показать пароль";
  return (
    <div className="password-field">
      <label htmlFor={id}>{label}</label>
      <div>
        <input {...props} id={id} type={shown ? "text" : "password"} />
        <button
          type="button"
          title={action}
          aria-label={action}
          aria-controls={id}
          onClick={() => setShown(!shown)}
        >
          {/* SVG Repo, CC0 https://www.svgrepo.com/svg/532493/eye */}
          <svg
            width="21"
            height="21"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M15.0007 12C15.0007 13.6569 13.6576 15 12.0007 15C10.3439 15 9.00073 13.6569 9.00073 12C9.00073 10.3431 10.3439 9 12.0007 9C13.6576 9 15.0007 10.3431 15.0007 12Z" />
            <path d="M12.0012 5C7.52354 5 3.73326 7.94288 2.45898 12C3.73324 16.0571 7.52354 19 12.0012 19C16.4788 19 20.2691 16.0571 21.5434 12C20.2691 7.94291 16.4788 5 12.0012 5Z" />
            {shown && <path d="M3 3l18 18" />}
          </svg>
        </button>
      </div>
    </div>
  );
}
