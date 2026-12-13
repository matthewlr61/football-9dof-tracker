# Rae (2003) 6-DOF Flight Dynamics Reference

Summary of equations and constants from:
> **William J. Rae (2003)**, *"Flight dynamics of an American football in a forward pass"*, *Sports Engineering* 6, 149–164.

## 1. Physical Constants (SI Units, p. 6)
- Mass: $m = 0.411\text{ kg}$ *(update with actual measured ball + pod mass)*
- Longitudinal moment of inertia (spin axis $x_B$): $I_x = 0.00194\text{ kg}\cdot\text{m}^2$
- Transverse moment of inertia ($y_B, z_B$): $I_t = 0.00321\text{ kg}\cdot\text{m}^2$
- Maximum transverse diameter: $d = 0.1725\text{ m}$
- Reference area: $S = \pi d^2 / 4 = 0.0233\text{ m}^2$
- Air density (standard sea level): $\rho = 1.226\text{ kg/m}^3$
- Gravity: $g = 9.80665\text{ m/s}^2$

## 2. Coordinate Frames
- **Space-fixed (NED):** $x_F$ downfield, $y_F$ right, $z_F$ downward (altitude is $-z_F$).
- **Body-fixed:** $x_B$ along nose axis (spin axis), $y_B$ right, $z_B$ downward (opposite laces at $\phi = 0$).
- **Aeroballistic (non-rolling):** $x_a = x_B$, $y_a$ horizontal, $z_a \perp x_a, y_a$. Removes high-frequency roll modulation to expose true wobble/precession angles $(\tilde{\alpha}, \tilde{\beta})$.

## 3. 6-DOF Nonlinear Equations of Motion (Eqs. 1, 4, 6)

Body translational velocities $(u, v, w)$ and angular rates $(p, q, r)$:

$$\dot{u} = \frac{X}{m} + g E_{31} - qw + rv, \quad \dot{v} = \frac{Y}{m} + g E_{32} - ru + pw, \quad \dot{w} = \frac{Z}{m} + g E_{33} - pv + qu$$

$$I_x \dot{p} = L, \quad I_t \dot{q} = M - pr(I_x - I_t), \quad I_t \dot{r} = N + pq(I_x - I_t)$$

Euler parameters / quaternion $(\xi, \eta, \zeta, \chi)$ (gimbal-lock-free, Eq. 6):

$$\begin{bmatrix}\dot{\xi}\\\dot{\eta}\\\dot{\zeta}\\\dot{\chi}\end{bmatrix} = \frac{1}{2}\begin{bmatrix}\chi & -\zeta & \eta \\ \zeta & \chi & -\xi \\ -\eta & \xi & \chi \\ -\xi & -\eta & -\zeta\end{bmatrix}\begin{bmatrix}p\\q\\r\end{bmatrix}$$

## 4. Wind-Tunnel Aerodynamic Model (Eqs. 7–12, $0 < \theta_{WT} < \pi/3$)
Let $V = \sqrt{u^2 + v^2 + w^2}$, $V_\perp = \sqrt{v^2 + w^2}$, $\sin\theta_{WT} = V_\perp / V$, and $q_{\text{dyn}} = \frac{1}{2}\rho V^2$:

- $F_{\text{axial}} = q_{\text{dyn}} S \cdot 0.14\cos\theta_{WT}$
- $F_{\text{normal}} = q_{\text{dyn}} S \cdot 0.80\,\theta_{WT}$
- $F_{\text{side}} = q_{\text{dyn}} S \cdot (-0.28\sin(1.5\,\theta_{WT}))$ *(measured at $+600\text{ rpm}$; scale with $p / p_{600}$)*
- $M_{WT} = q_{\text{dyn}} S d \cdot 0.165\sin(2\theta_{WT})$

Resolved into body axes:
- $X = -F_{\text{axial}}$
- $Y = (-v F_{\text{normal}} + w F_{\text{side}}) / V_\perp$
- $Z = (-w F_{\text{normal}} - v F_{\text{side}}) / V_\perp$
- $L = 0$, $M = M_{WT} (w / V_\perp)$, $N = -M_{WT} (v / V_\perp)$

## 5. IMU-to-Physics Mapping
1. **Direct IMU measurements:** Spin rate $p$ (RPM), transverse rates $(q, r)$, release/catch timestamps ($T_{\text{flight}}$), pre-release attitude from gravity + magnetometer, and full flight quaternion $q(t)$ via gyro + magnetometer (switching off gravity-referenced accel correction during free-fall).
2. **Derived wobble metrics:** Spin-to-wobble ratio $S/W$ (vacuum = $1.67$, typical NFL pass $\approx 1.80$), wobble cone angle $\theta_{WT}(t)$, and aeroballistic wind angles $(\tilde{\alpha}, \tilde{\beta})$.
3. **3D Trajectory & Drift Reconstruction:** Fit initial velocity $(V_i, \gamma_i)$ and initial wind angles $(\alpha_i, \beta_i)$ in the Rae RK4 forward model against the measured $T_{\text{flight}}$, release attitude, $(p, q, r)$ trace, and specific-force acceleration during flight.
