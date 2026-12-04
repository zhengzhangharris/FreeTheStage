// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// Agent negotiation with a public protocol, sealed valuations (commit-reveal) and HBAR escrow.
/// The referee's protocol (who proposes first, alternating or one-sided offers, number of rounds) is stored at open
/// and enforced on every bid. The referee also commits to a benchmark (the SPE price) before anyone bids; after the
/// envelopes are revealed, verifyBenchmark() recomputes it with the public spePrice() formula and checks the commitment.
/// Every agent bids from its own account; buyer-side bids are backed by escrowed HBAR. A responder accepts on-chain,
/// and the referee can only settle the deal that was accepted: it pays the seller, refunds the rest and stores grades.
/// The deal's terms are hashed on-chain: termsHash (item + clauses, committed at open) and finalTerms (sha256 of the full
/// terms JSON the referee publishes on HCS at settlement). The contract NFT is a native HTS NFT pointing to that message.
contract Mechanism {
    /// one price unit = 0.01 HBAR. Inside Hedera's EVM msg.value is in tinybars (8 decimals).
    uint256 public constant UNIT = 1e6;

    struct Rules {
        uint8 rounds;
        bool sellerFirst;
        bool alternating;
        uint8 objective; // 0 = max seller revenue, 1 = fairest deal
        uint16 deltaBps; // per-round discount for the SPE, in basis points
        uint256 minPrice;
        uint256 maxPrice;
        uint256 step;
    }

    struct Negotiation {
        address referee;
        address opener;
        bool openerSells;
        Rules rules;
        address[] parties;
        bool settled;
        bool deal;
        uint256 price;
        address seller;
        address buyer;
        bytes1 sellerGrade;
        bytes1 buyerGrade;
        bytes32 benchmarkCommit;
        uint8 round;
        bool agreed;
        address agreedWith;
        uint256 agreedPrice;
        uint256 benchmark;
        bytes32 termsHash;
        bytes32 finalTerms;
    }

    struct Offer {
        uint256 price;
        uint8 round;
    }

    mapping(uint256 => Negotiation) internal negotiations;
    mapping(uint256 => mapping(address => Offer)) public offers;
    mapping(uint256 => mapping(address => uint256)) public revealedValue;
    mapping(uint256 => mapping(address => bytes32)) public commits;
    mapping(uint256 => mapping(address => uint256)) public escrow;
    mapping(uint256 => mapping(address => bool)) public revealed;
    uint256 public count;

    event Opened(uint256 indexed id, address indexed opener, bool openerSells, address referee, Rules rules, bytes32 benchmarkCommit);
    event Accepted(uint256 indexed id, uint8 round, address indexed by, address indexed proposer, uint256 price);
    event BenchmarkVerified(uint256 indexed id, uint256 price, uint256 floor, uint256 cap);
    event Joined(uint256 indexed id, address indexed agent);
    event Committed(uint256 indexed id, address indexed party, bytes32 commitment);
    event Bid(uint256 indexed id, uint8 round, address indexed bidder, uint256 price, uint256 escrowed);
    event Settled(uint256 indexed id, bool deal, uint256 price, address seller, address buyer, bytes1 sellerGrade, bytes1 buyerGrade);
    event Paid(uint256 indexed id, address indexed to, uint256 amount);
    event RevenueReported(uint256 indexed id, uint256 amount, uint256 sellerShare, uint256 buyerShare);
    event Revealed(uint256 indexed id, address indexed party, uint256 value);
    event TermsCommitted(uint256 indexed id, bytes32 termsHash);
    event TermsFinal(uint256 indexed id, bytes32 finalTerms);

    /// termsHash: sha256 of the item and the resolved clauses (no prices), fixed before any bid
    function open(bool sells, address referee, Rules calldata rules, bytes32 commitment, bytes32 benchmarkCommit, bytes32 termsHash) external returns (uint256 id) {
        require(rules.minPrice <= rules.maxPrice && rules.rounds > 0 && rules.deltaBps <= 10000, "bad rules");
        id = ++count;
        Negotiation storage n = negotiations[id];
        (n.referee, n.opener, n.openerSells, n.rules, n.benchmarkCommit) = (referee, msg.sender, sells, rules, benchmarkCommit);
        n.termsHash = termsHash;
        emit Opened(id, msg.sender, sells, referee, rules, benchmarkCommit);
        emit TermsCommitted(id, termsHash);
        _join(id, commitment);
    }

    function join(uint256 id, bytes32 commitment) external {
        require(negotiations[id].opener != address(0) && msg.sender != negotiations[id].opener, "bad join");
        _join(id, commitment);
        emit Joined(id, msg.sender);
    }

    function _join(uint256 id, bytes32 c) private {
        Negotiation storage n = negotiations[id];
        require(!n.settled, "settled");
        require(commits[id][msg.sender] == 0, "committed");
        commits[id][msg.sender] = c;
        n.parties.push(msg.sender);
        emit Committed(id, msg.sender, c);
    }

    function isBuyer(uint256 id, address a) public view returns (bool) {
        Negotiation storage n = negotiations[id];
        return (a == n.opener) != n.openerSells;
    }

    /// whose turn it is to propose: the first mover in round 1; after that the same side (one-sided) or the other side
    function sellerProposes(uint256 id, uint8 round) public view returns (bool) {
        Rules storage r = negotiations[id].rules;
        return r.sellerFirst != (r.alternating && round % 2 == 0);
    }

    /// a proposal, only from the side whose turn it is, never past the last round or back to an earlier round.
    /// Buyer-side proposals must be fully backed: escrow (topped up by msg.value) >= price * UNIT
    function bid(uint256 id, uint8 round, uint256 price) external payable {
        Negotiation storage n = negotiations[id];
        require(!n.settled && !n.agreed, "closed");
        require(commits[id][msg.sender] != 0, "not a party");
        require(round >= 1 && round <= n.rules.rounds && round >= n.round, "bad round");
        require(isBuyer(id, msg.sender) != sellerProposes(id, round), "not your turn");
        require(price >= n.rules.minPrice && price <= n.rules.maxPrice, "price out of range");
        _escrow(id, price);
        (n.round, offers[id][msg.sender]) = (round, Offer(price, round));
        emit Bid(id, round, msg.sender, price, escrow[id][msg.sender]);
    }

    /// the responder accepts a proposal made this round; a buyer must have the price in escrow
    function accept(uint256 id, uint8 round, address proposer) external payable {
        Negotiation storage n = negotiations[id];
        require(!n.settled && !n.agreed, "closed");
        require(commits[id][msg.sender] != 0 && commits[id][proposer] != 0, "not a party");
        require(round == n.round && offers[id][proposer].round == round, "no such offer");
        require(isBuyer(id, msg.sender) == sellerProposes(id, round) && isBuyer(id, proposer) != sellerProposes(id, round), "not your turn");
        require(msg.sender == n.opener || proposer == n.opener, "opener must be in the deal");
        uint256 price = offers[id][proposer].price;
        _escrow(id, price);
        (n.agreed, n.agreedWith, n.agreedPrice) = (true, msg.sender == n.opener ? proposer : msg.sender, price);
        emit Accepted(id, round, msg.sender, proposer, price);
    }

    function _escrow(uint256 id, uint256 price) private {
        if (isBuyer(id, msg.sender)) {
            escrow[id][msg.sender] += msg.value;
            require(escrow[id][msg.sender] >= price * UNIT, "escrow too low");
        } else require(msg.value == 0, "sellers escrow nothing");
    }

    /// finalTerms: sha256 of the full terms JSON published on HCS (item, clauses, price, parties, protocol, termsHash)
    function settle(uint256 id, address winner, bool deal, uint256 price, bytes1 sellerGrade, bytes1 buyerGrade, bytes32 finalTerms) external {
        Negotiation storage n = negotiations[id];
        require(msg.sender == n.referee, "not referee");
        require(!n.settled, "settled");
        require(_isGrade(sellerGrade) && _isGrade(buyerGrade), "bad grade");
        (n.settled, n.finalTerms) = (true, finalTerms);
        emit TermsFinal(id, finalTerms);
        if (deal) {
            require(n.agreed && winner == n.agreedWith && price == n.agreedPrice, "not the accepted deal");
            (n.seller, n.buyer) = n.openerSells ? (n.opener, winner) : (winner, n.opener);
            require(escrow[id][n.buyer] >= price * UNIT, "escrow too low");
            escrow[id][n.buyer] -= price * UNIT;
            _pay(id, n.seller, price * UNIT);
        }
        (n.deal, n.price, n.sellerGrade, n.buyerGrade) = (deal, deal ? price : 0, sellerGrade, buyerGrade);
        emit Settled(id, deal, n.price, n.seller, n.buyer, sellerGrade, buyerGrade);
        for (uint256 i; i < n.parties.length; i++) {
            address a = n.parties[i];
            uint256 left = escrow[id][a];
            if (left > 0) {
                escrow[id][a] = 0;
                _pay(id, a, left);
            }
        }
    }

    function _pay(uint256 id, address to, uint256 amount) private {
        (bool ok, ) = to.call{value: amount}("");
        require(ok, "payment failed");
        emit Paid(id, to, amount);
    }

    /// opening your own envelope only ever reveals your own owner's value, so it is allowed once bidding is over or any time after
    function reveal(uint256 id, uint256 value, bytes32 salt) external {
        require(!revealed[id][msg.sender] && commitment(value, salt) == commits[id][msg.sender], "bad reveal");
        (revealed[id][msg.sender], revealedValue[id][msg.sender]) = (true, value);
        emit Revealed(id, msg.sender, value);
    }

    /// The referee's benchmark: the subgame-perfect equilibrium price of the stored protocol on the deal zone [floor, cap].
    /// Alternating offers: the round-t proposer keeps all but what the responder would get as the next proposer, discounted
    /// (x_T = 1, x_t = 1 - delta * x_{t+1}); one-sided: the proposer keeps everything. Same integer math as src/solver.js.
    function spePrice(uint256 floor, uint256 cap, bool sellerFirst, bool alternating, uint8 rounds, uint16 deltaBps) public pure returns (uint256) {
        require(cap >= floor && rounds >= 1, "no deal zone");
        uint256 x = 10000;
        if (alternating) for (uint256 t = 1; t < rounds; t++) x = 10000 - (x * deltaBps) / 10000;
        uint256 take = ((cap - floor) * x) / 10000;
        return sellerFirst ? floor + take : cap - take;
    }

    /// after both envelopes are open, the referee reveals the benchmark it committed to at open; the contract recomputes it
    function verifyBenchmark(uint256 id, address counterparty, uint256 price, bytes32 salt) external {
        Negotiation storage n = negotiations[id];
        require(msg.sender == n.referee, "not referee");
        (address s, address b) = n.openerSells ? (n.opener, counterparty) : (counterparty, n.opener);
        require(revealed[id][s] && revealed[id][b], "envelopes not open");
        (uint256 floor, uint256 cap) = (revealedValue[id][s], revealedValue[id][b]);
        require(keccak256(abi.encodePacked(price, floor, cap, salt)) == n.benchmarkCommit, "bad benchmark commit");
        require(spePrice(floor, cap, n.rules.sellerFirst, n.rules.alternating, n.rules.rounds, n.rules.deltaBps) == price, "benchmark mismatch");
        n.benchmark = price;
        emit BenchmarkVerified(id, price, floor, cap);
    }

    /// MOCK Moment oracle: the referee reports event revenue; the split follows the deal (seller gets the price first,
    /// the rest goes to the buyer). Only an event is emitted, no funds move.
    function reportRevenue(uint256 id, uint256 amount) external {
        Negotiation storage n = negotiations[id];
        require(msg.sender == n.referee, "not referee");
        require(n.deal, "no deal");
        uint256 sellerShare = amount < n.price ? amount : n.price;
        emit RevenueReported(id, amount, sellerShare, amount - sellerShare);
    }

    function get(uint256 id) external view returns (Negotiation memory) {
        return negotiations[id];
    }

    function commitment(uint256 value, bytes32 salt) public pure returns (bytes32) {
        return keccak256(abi.encodePacked(value, salt));
    }

    function _isGrade(bytes1 g) private pure returns (bool) {
        return g == "A" || g == "B" || g == "C";
    }
}
