// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

/// @title SafetyModuleV2
/// @notice $CIRRAVA staking as a first-loss layer for the Earn vault.
///
/// Stakers deposit CIRRAVA and receive non-transferable shares (stkCIRRAVA). If the Earn vault takes a loss, the owner
/// can slash up to `maxSlashBps` of the stake per call and send it to a recovery address. Every share loses the same.
///
/// Leaving: `startCooldown()`, wait `cooldownPeriod`, withdraw within `unstakeWindow`. A stake earns rewards and can be
/// slashed during all of it.
///
/// Freeze: a slash waits in the owner's timelock, so the guardian can freeze withdrawals at once, for at most
/// FREEZE_DURATION and at most once per FREEZE_SPACING, normally in the same transaction that queues the slash. A
/// window the freeze overlapped stays open for a full `unstakeWindow` after it.
/// What this does NOT prevent: someone whose window is open before the freeze can leave first, and a second slash
/// queued before the next freeze is available has no freeze.
///
/// Rewards are paid in CIRRAVA and vest linearly into the stake. One stream runs at a time. If the last staker leaves,
/// the part that has not vested is parked and added to the next stream.
///
/// Intended setup: owner = the Cirrava timelock, guardian and rewards distributor = the Cirrava Safe.
contract SafetyModuleV2 is ERC4626, Ownable2Step, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 public constant MAX_SLASH_LIMIT_BPS = 5_000; // never more than 50% per slash
    uint256 public constant MIN_COOLDOWN = 3 days; // above the owner's 48 h delay
    uint256 public constant MAX_COOLDOWN = 30 days;
    uint256 public constant FREEZE_DURATION = 3 days;
    uint256 public constant FREEZE_SPACING = 7 days; // from the start of one freeze to the start of the next
    uint256 public constant MIN_WINDOW = 1 days;
    /// @dev a window given back after a freeze always ends before the next freeze can start
    uint256 public constant MAX_WINDOW = FREEZE_SPACING - FREEZE_DURATION;
    uint256 public constant MIN_REWARD_DURATION = 7 days;
    uint256 public constant MAX_REWARD_DURATION = 365 days;
    /// @notice smallest share balance (1e-6 CIRRAVA at the initial price), so the 1,000 virtual shares stay negligible
    uint256 public constant MIN_SHARES = 1e15;
    uint256 private constant RATE_SCALE = 1e18; // rewardRate is stored scaled, so a stream leaves no rounding dust

    uint256 public cooldownPeriod;
    uint256 public unstakeWindow;
    uint256 public maxSlashBps;
    mapping(address => uint256) public cooldownStart;

    address public guardian;
    uint256 public frozenFrom; // the latest freeze; 0 = never
    uint256 public frozenUntil;

    address public rewardsDistributor;
    uint256 public rewardRate; // CIRRAVA per second vesting into the stake, scaled by 1e18
    uint256 public periodFinish;
    uint256 public parkedRewards; // left over when the last staker left; part of the next stream
    uint256 public held; // CIRRAVA this contract accounts for; tokens sent to it directly are not counted

    event CooldownStarted(address indexed user, uint256 at);
    event Slashed(uint256 assets, address indexed recipient, string reason);
    event ParamsSet(uint256 cooldownPeriod, uint256 unstakeWindow, uint256 maxSlashBps);
    event GuardianSet(address indexed guardian);
    event Frozen(uint256 until);
    event Unfrozen(uint256 at);
    event RewardsDistributorSet(address indexed distributor);
    event RewardAdded(uint256 reward, uint256 duration, uint256 rate, uint256 periodFinish);
    event RewardsParked(uint256 amount);
    event Swept(address indexed to, uint256 amount);

    constructor(
        IERC20 stakeToken,
        address owner_,
        address guardian_,
        address distributor_,
        uint256 cooldown_,
        uint256 window_,
        uint256 maxSlashBps_
    ) ERC20("Staked CIRRAVA", "stkCIRRAVA") ERC4626(stakeToken) Ownable(owner_) {
        _setGuardian(guardian_);
        _setDistributor(distributor_);
        _setParams(cooldown_, window_, maxSlashBps_);
    }

    // ---------------------------------------------------------------- accounting

    /// @notice Rewards notified but not vested yet. They are held by the contract but are not stake.
    function unvestedRewards() public view returns (uint256) {
        if (block.timestamp >= periodFinish) return 0;
        return (periodFinish - block.timestamp) * rewardRate / RATE_SCALE;
    }

    /// @notice Staked CIRRAVA backing the shares: everything accounted for minus rewards that are unvested or parked.
    ///         It is 0 whenever there are no shares, so the share price always restarts from the initial one.
    function totalAssets() public view override returns (uint256) {
        uint256 notStake = unvestedRewards() + parkedRewards;
        return held > notStake ? held - notStake : 0;
    }

    // ---------------------------------------------------------------- staking

    /// @dev Only for yourself: a deposit resets the receiver's cooldown, so depositing for someone else could grief them.
    function _deposit(address caller, address receiver, uint256 assets, uint256 shares) internal override nonReentrant {
        require(receiver == caller, "self only");
        require(balanceOf(receiver) + shares >= MIN_SHARES, "too small"); // also refuses a deposit that mints 0 shares
        require(shares > 0, "zero shares");
        if (cooldownStart[receiver] != 0) cooldownStart[receiver] = 0;
        held += assets;
        super._deposit(caller, receiver, assets, shares);
    }

    /// @notice Starts (or restarts) the cooldown. Calling it inside an open window gives that window up.
    function startCooldown() external {
        require(balanceOf(msg.sender) > 0, "nothing staked");
        cooldownStart[msg.sender] = block.timestamp;
        emit CooldownStarted(msg.sender, block.timestamp);
    }

    /// @notice When `user` can withdraw, with the latest freeze taken into account. (0, 0) = no cooldown running.
    function windowOf(address user) public view returns (uint256 open, uint256 end) {
        uint256 s = cooldownStart[user];
        if (s == 0) return (0, 0);
        open = s + cooldownPeriod;
        end = open + unstakeWindow;
        if (frozenFrom <= end && frozenUntil > open) {
            // the freeze overlapped the window: a full window from the end of the freeze, if that is later
            uint256 givenBack = frozenUntil + unstakeWindow;
            if (givenBack > end) end = givenBack;
        }
    }

    function canUnstake(address user) public view returns (bool) {
        if (block.timestamp < frozenUntil) return false;
        (uint256 open, uint256 end) = windowOf(user);
        return open != 0 && block.timestamp >= open && block.timestamp <= end;
    }

    function maxWithdraw(address owner_) public view override returns (uint256) {
        return canUnstake(owner_) ? super.maxWithdraw(owner_) : 0;
    }

    function maxRedeem(address owner_) public view override returns (uint256) {
        return canUnstake(owner_) ? super.maxRedeem(owner_) : 0;
    }

    function _withdraw(address caller, address receiver, address owner_, uint256 assets, uint256 shares)
        internal
        override
        nonReentrant
    {
        require(canUnstake(owner_), "not withdrawable");
        held -= assets;
        super._withdraw(caller, receiver, owner_, assets, shares);
        // a leftover below MIN_SHARES is burned, so no one can hold a supply so small the virtual shares matter
        uint256 left = balanceOf(owner_);
        if (left > 0 && left < MIN_SHARES) {
            _burn(owner_, left);
            left = 0;
        }
        if (left == 0) cooldownStart[owner_] = 0;
        if (totalSupply() == 0) _parkAll();
    }

    /// @dev Nobody is left: keep the unvested stream and any rounding dust for the next stream, instead of leaving
    ///      it to the virtual shares.
    function _parkAll() internal {
        rewardRate = 0;
        periodFinish = block.timestamp;
        parkedRewards = held;
        if (held > 0) emit RewardsParked(held);
    }

    /// @dev Shares only mint and burn: a transfer would let a stake skip its cooldown.
    function _update(address from, address to, uint256 value) internal override {
        require(from == address(0) || to == address(0), "non-transferable");
        super._update(from, to, value);
    }

    /// @dev Virtual shares against first-depositor inflation (CIRRAVA has 18 decimals).
    function _decimalsOffset() internal pure override returns (uint8) {
        return 3;
    }

    // ---------------------------------------------------------------- freeze

    /// @notice Stop withdrawals for FREEZE_DURATION. Meant to be sent together with the queued slash.
    function freeze() external {
        require(msg.sender == guardian, "not guardian");
        require(frozenFrom == 0 || block.timestamp >= frozenFrom + FREEZE_SPACING, "too soon");
        frozenFrom = block.timestamp;
        frozenUntil = block.timestamp + FREEZE_DURATION;
        emit Frozen(frozenUntil);
    }

    /// @notice End a running freeze early. The next one still has to wait for FREEZE_SPACING.
    function unfreeze() external {
        require(msg.sender == guardian || msg.sender == owner(), "not allowed");
        require(block.timestamp < frozenUntil, "not frozen");
        frozenUntil = block.timestamp;
        emit Unfrozen(block.timestamp);
    }

    function setGuardian(address guardian_) external onlyOwner {
        _setGuardian(guardian_);
    }

    function _setGuardian(address guardian_) internal {
        require(guardian_ != address(0), "zero guardian");
        guardian = guardian_;
        emit GuardianSet(guardian_);
    }

    // ---------------------------------------------------------------- slashing

    /// @notice Send up to `maxAssets` of the stake to `recipient`, never more than `maxSlashBps` of it.
    ///         The amount is limited when this runs, so a slash queued before someone left still takes what it can.
    function slash(uint256 maxAssets, address recipient, string calldata reason)
        external
        onlyOwner
        nonReentrant
        returns (uint256 assets)
    {
        require(recipient != address(0) && recipient != address(this), "bad recipient");
        assets = Math.min(maxAssets, Math.mulDiv(totalAssets(), maxSlashBps, 10_000));
        require(assets > 0, "nothing to slash");
        held -= assets;
        IERC20(asset()).safeTransfer(recipient, assets);
        emit Slashed(assets, recipient, reason);
    }

    function setParams(uint256 cooldown_, uint256 window_, uint256 maxSlashBps_) external onlyOwner {
        _setParams(cooldown_, window_, maxSlashBps_);
    }

    function _setParams(uint256 cooldown_, uint256 window_, uint256 maxSlashBps_) internal {
        require(cooldown_ >= MIN_COOLDOWN && cooldown_ <= MAX_COOLDOWN, "cooldown");
        require(window_ >= MIN_WINDOW && window_ <= MAX_WINDOW, "window");
        require(maxSlashBps_ <= MAX_SLASH_LIMIT_BPS, "slash cap");
        cooldownPeriod = cooldown_;
        unstakeWindow = window_;
        maxSlashBps = maxSlashBps_;
        emit ParamsSet(cooldown_, window_, maxSlashBps_);
    }

    // ---------------------------------------------------------------- rewards

    function setRewardsDistributor(address distributor_) external onlyOwner {
        _setDistributor(distributor_);
    }

    function _setDistributor(address distributor_) internal {
        require(distributor_ != address(0), "zero distributor");
        rewardsDistributor = distributor_;
        emit RewardsDistributorSet(distributor_);
    }

    /// @notice Pull `reward` CIRRAVA from the distributor and vest it, plus anything parked, over `duration` seconds.
    ///         Only when the previous stream has ended, so a running stream can't be stretched or shortened.
    function notifyRewardAmount(uint256 reward, uint256 duration) external nonReentrant {
        require(msg.sender == rewardsDistributor, "not distributor");
        require(block.timestamp >= periodFinish, "stream running");
        require(duration >= MIN_REWARD_DURATION && duration <= MAX_REWARD_DURATION, "duration");
        require(totalSupply() > 0, "no stakers");
        uint256 total = reward + parkedRewards;
        require(total > 0, "zero reward");
        parkedRewards = 0;
        held += reward;
        if (reward > 0) IERC20(asset()).safeTransferFrom(msg.sender, address(this), reward);
        rewardRate = total * RATE_SCALE / duration;
        periodFinish = block.timestamp + duration;
        emit RewardAdded(total, duration, rewardRate, periodFinish);
    }

    /// @notice With no shares left nothing here belongs to a staker (parked rewards, dust, tokens sent directly): return it.
    function sweep() external nonReentrant {
        require(msg.sender == rewardsDistributor, "not distributor");
        require(totalSupply() == 0, "stakers");
        parkedRewards = 0;
        held = 0;
        uint256 amount = IERC20(asset()).balanceOf(address(this));
        require(amount > 0, "nothing");
        IERC20(asset()).safeTransfer(msg.sender, amount);
        emit Swept(msg.sender, amount);
    }
}
