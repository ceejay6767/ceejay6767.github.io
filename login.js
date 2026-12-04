document.addEventListener('DOMContentLoaded', () => {
  const form = document.getElementById('login-form');
  const alertBox = document.getElementById('error-alert');
  const btn = document.getElementById('submit-btn');
  const btnText = document.getElementById('btn-text');
  const user = document.getElementById('username');
  const pass = document.getElementById('password');

  
document.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
        form.dispatchEvent(new Event('submit'));
    }
});

  const LABEL = 'Authorize & Open Dashboard';

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    alertBox.hidden = true;

    const username = user.value.trim();
    const password = pass.value;

    btnText.textContent = 'Authenticating..';
    btn.disabled = true;

    setTimeout(() => {
      if (username === 'admin' && password === 'biochar2026') {
        localStorage.setItem('biochar_auth', 'true');
        btnText.textContent = 'Access Granted';
        setTimeout(() => { window.location.href = 'dashboard.html'; }, 400);
      } else {
        btnText.textContent = LABEL;
        btn.disabled = false;
        alertBox.hidden = false;
        user.value = '';
        pass.value = '';
        user.focus();
      }
    }, 800);
  });
});