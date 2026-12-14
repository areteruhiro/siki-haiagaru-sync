(() => {
  const form = document.getElementById('login-form')
  const email = document.getElementById('email')
  const password = document.getElementById('password')
  const secondFactorCode = document.getElementById('two-factor')
  const save = document.getElementById('save-credentials')
  const forget = document.getElementById('forget-credentials')
  const button = document.getElementById('login-button')
  const status = document.getElementById('status')

  form.addEventListener('submit', event => {
    event.preventDefault()
    if (button.disabled) return
    window.__sikiMegaCredentials = {
      email: email.value,
      password: password.value,
      secondFactorCode: secondFactorCode.value,
      save: !save.disabled && save.checked
    }
    email.value = ''
    password.value = ''
    secondFactorCode.value = ''
    button.disabled = true
    status.dataset.error = 'false'
    status.textContent = 'MEGAへログインしています…'
  })

  function forgetSaved() {
    window.__sikiMegaForget = true
  }
  save.addEventListener('change', () => {
    if (!save.checked && !forget.hidden) forgetSaved()
  })
  forget.addEventListener('click', () => {
    email.value = ''
    password.value = ''
    save.checked = false
    forgetSaved()
  })
  window.configureSikiMegaCredentials = ({ available, saved }) => {
    save.disabled = !available
    save.checked = !!saved
    forget.hidden = !saved
    if (saved) {
      email.value = saved.email
      password.value = saved.password
      button.focus()
    }
  }
  window.sikiMegaCredentialsDeleted = () => { forget.hidden = true }

  window.setSikiMegaStatus = value => {
    if (!value || typeof value.message !== 'string') return
    status.textContent = value.message
    status.dataset.error = value.isError ? 'true' : 'false'
    button.disabled = !value.isError && value.message.includes('ログインしています')
  }
})()
