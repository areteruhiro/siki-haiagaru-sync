(() => {
  const form = document.getElementById('login-form')
  const email = document.getElementById('email')
  const password = document.getElementById('password')
  const secondFactorCode = document.getElementById('two-factor')
  const button = document.getElementById('login-button')
  const status = document.getElementById('status')

  form.addEventListener('submit', event => {
    event.preventDefault()
    if (button.disabled) return
    window.__sikiMegaCredentials = {
      email: email.value,
      password: password.value,
      secondFactorCode: secondFactorCode.value
    }
    email.value = ''
    password.value = ''
    secondFactorCode.value = ''
    button.disabled = true
    status.dataset.error = 'false'
    status.textContent = 'MEGAへログインしています…'
  })

  window.setSikiMegaStatus = value => {
    if (!value || typeof value.message !== 'string') return
    status.textContent = value.message
    status.dataset.error = value.isError ? 'true' : 'false'
    button.disabled = !value.isError && value.message.includes('ログインしています')
  }
})()
